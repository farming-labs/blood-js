#ifndef BLOOD_JS_DISPATCH_H
#define BLOOD_JS_DISPATCH_H

#include "callback.h"
#include "abort.h"
#include <pthread.h>

typedef struct bj_waiter {
    unsigned owners;
    struct bj_channel *channel;
} bj_waiter;

// Blood waits for one request at a time. The pool thread owns its stack frame
// until the JS thread has returned or closed the channel.
typedef struct bj_channel {
    pthread_mutex_t lock;
    pthread_cond_t ready;
    napi_threadsafe_function function;
    bj_request *pending;
    // Copies of the calls that Blood does not wait for. They come before the pending one.
    bj_request *first;
    bj_request *last;
    size_t size;
    // The JS thread has been told about the requests and will look at all of them.
    bool notified;
    // An exception or an abort has ended the queue.
    bool stopped;
    // The request that the JS thread is working on, or whose Promise it waits for.
    bj_request *current;
    bj_callback *callbacks;
    bj_cancel *cancel;
    napi_ref exception;
    napi_ref promise;
    bj_waiter *waiting;
    void *task;
    void (*finish)(napi_env, void *);
    // Blood has finished. The task waits for the rest of the queue.
    bool ended;
    bool awaited;
    unsigned owners;
    bool closed;
} bj_channel;

// Call this with the lock.
static void bj_notify(bj_channel *channel) {
    if (channel->notified) return;
    napi_status status = napi_call_threadsafe_function(channel->function, NULL, napi_tsfn_nonblocking);
    channel->notified = status == napi_ok;
    if (channel->notified) return;
    channel->pending = NULL;
    if (status == napi_closing) channel->function = NULL;
    channel->closed = true;
}

static bool bj_send(bj_request *request) {
    bj_callback *cb = request->callback;
    bj_channel *channel = cb->channel;
    pthread_mutex_lock(&channel->lock);
    if (!channel->stopped && !channel->closed) {
        channel->pending = request;
        bj_notify(channel);
        while (channel->pending) pthread_cond_wait(&channel->ready, &channel->lock);
    }
    if (cb->caught && channel->stopped && channel->exception) bj_say(cb, "An earlier callback threw an exception.");
    pthread_mutex_unlock(&channel->lock);
    return request->ok;
}

// Blood waits for room if JavaScript falls behind, so that the queue cannot fill the memory.
#define BJ_QUEUE_BYTES (1 << 20)

static inline bool bj_post(bj_request *request) {
    bj_channel *channel = request->callback->channel;
    bj_request *copy = request->copy(request);
    if (!copy) return false;
    pthread_mutex_lock(&channel->lock);
    while (channel->size >= BJ_QUEUE_BYTES && !channel->stopped && !channel->closed)
        pthread_cond_wait(&channel->ready, &channel->lock);
    if (!channel->stopped && !channel->closed) bj_notify(channel);
    bool ok = !channel->stopped && !channel->closed;
    if (ok) {
        if (channel->last) channel->last->next = copy;
        else channel->first = copy;
        channel->last = copy;
        channel->size += copy->size;
    }
    pthread_mutex_unlock(&channel->lock);
    if (!ok) free(copy);
    return ok;
}

static void bj_release_waiter(napi_env env, void *data, void *hint) {
    (void)env;
    (void)hint;
    bj_waiter *waiter = data;
    if (--waiter->owners == 0) free(waiter);
}

// Only the JS thread accesses the waiter. A Promise may settle after cancellation.
static void bj_detach_waiter(bj_channel *channel) {
    bj_waiter *waiter = channel->waiting;
    if (!waiter) return;
    channel->waiting = NULL;
    waiter->channel = NULL;
    bj_release_waiter(NULL, waiter, NULL);
}

// Call this with the lock.
static void bj_clear_queue(bj_channel *channel) {
    while (channel->first) {
        bj_request *next = channel->first->next;
        free(channel->first);
        channel->first = next;
    }
    channel->last = NULL;
    channel->size = 0;
}

static void bj_stop_channel(void *data) {
    bj_channel *channel = data;
    bj_detach_waiter(channel);
    pthread_mutex_lock(&channel->lock);
    channel->closed = true;
    if (channel->current && channel->current->size) free(channel->current);
    channel->current = NULL;
    bj_clear_queue(channel);
    channel->pending = NULL;
    pthread_cond_signal(&channel->ready);
    pthread_mutex_unlock(&channel->lock);
}

static void bj_release_channel(bj_channel *channel) {
    if (--channel->owners != 0) return;
    pthread_mutex_destroy(&channel->lock);
    pthread_cond_destroy(&channel->ready);
    free(channel);
}

static void bj_release_promise(napi_env env, bj_channel *channel) {
    if (!env || !channel->promise) return;
    bj_ok(env, napi_delete_reference(env, channel->promise));
    channel->promise = NULL;
}

static void bj_channel_finalizer(napi_env env, void *data, void *hint) {
    (void)hint;
    bj_channel *channel = data;
    bj_stop_channel(channel);
    bj_release_promise(env, channel);
    channel->function = NULL;
    if (channel->finish) channel->finish(NULL, channel->task);
    bj_release_channel(channel);
}

static void bj_capture(bj_request *request, napi_env env, napi_value error) {
    if (request->callback->caught) {
        bj_explain(request->callback, error);
        return;
    }
    bj_channel *channel = request->callback->channel;
    // Blood fails with the first exception, even if it calls JavaScript again on the way out.
    if (channel->exception) return;
    // Box the exception so undefined, symbols and other primitives keep their identity.
    napi_value box;
    napi_property_descriptor item = { .utf8name = "reason", .value = error };
    if (napi_create_object(env, &box) == napi_ok &&
        napi_define_properties(env, box, 1, &item) == napi_ok)
        bj_ok(env, napi_create_reference(env, box, 1, &channel->exception));
}

static inline bool bj_aborted(const bj_channel *channel) {
    return channel->cancel && channel->cancel->aborted;
}

// The current request has its answer. Blood either waits for it or has queued it.
static void bj_resume(bj_channel *channel, bool ok) {
    bj_request *request = channel->current;
    channel->current = NULL;
    ok = ok && !bj_aborted(channel);
    size_t size = request->size;
    if (size) free(request);
    else request->ok = ok;
    pthread_mutex_lock(&channel->lock);
    if (size) {
        channel->size -= size;
        if (!ok) {
            channel->stopped = true;
            bj_clear_queue(channel);
        }
        // Let other events run before the next call. This one still has to look at the rest.
        channel->notified = false;
        bj_notify(channel);
    } else channel->pending = NULL;
    if (!size || channel->size <= BJ_QUEUE_BYTES / 2) pthread_cond_signal(&channel->ready);
    pthread_mutex_unlock(&channel->lock);
}

static void bj_interrupt(void *data) {
    bj_channel *channel = data;
    // During a synchronous call the JS frame is still using the native request.
    if (!channel->waiting) return;
    bj_detach_waiter(channel);
    bj_resume(channel, false);
}

static void bj_capture_pending(bj_request *request, napi_env env) {
    napi_value error;
    if (napi_get_and_clear_last_exception(env, &error) == napi_ok)
        bj_capture(request, env, error);
}

static napi_value bj_settle(napi_env env, napi_callback_info info, bool fulfilled) {
    void *data;
    size_t count = 1;
    napi_value value;
    if (!bj_ok(env, napi_get_cb_info(env, info, &count, &value, NULL, &data))) return NULL;
    bj_channel *channel = ((bj_waiter *)data)->channel;
    if (!channel) return bj_make_void(env);
    bj_request *request = channel->current;
    bj_detach_waiter(channel);
    bool ok = false;
    if (!fulfilled) bj_capture(request, env, value);
    else if (!(ok = request->consume(request, value))) bj_capture_pending(request, env);
    bj_resume(channel, ok);
    return bj_make_void(env);
}

static napi_value bj_fulfilled(napi_env env, napi_callback_info info) {
    return bj_settle(env, info, true);
}

static napi_value bj_rejected(napi_env env, napi_callback_info info) {
    return bj_settle(env, info, false);
}

static bool bj_receive(bj_request *request, napi_value value) {
    bj_callback *cb = request->callback;
    napi_env env = cb->env;
    bool promised;
    if (!bj_ok(env, napi_is_promise(env, value, &promised))) return false;
    if (!promised) return request->consume(request, value);

    // Waiting on the enclosing call would keep its native thread alive forever.
    napi_value outer;
    bool cycle;
    if (!bj_ok(env, napi_get_reference_value(env, cb->channel->promise, &outer)) ||
        !bj_ok(env, napi_strict_equals(env, outer, value, &cycle))) return false;
    if (cycle) {
        napi_throw_type_error(env, "ERR_BLOOD_CALLBACK_CYCLE",
                              "The callback returned its own Blood call. Return a value or an independent Promise.");
        return false;
    }

    napi_value global, promise, prototype, then, handlers[2];
    if (!bj_ok(env, napi_get_global(env, &global)) ||
        !bj_ok(env, napi_get_named_property(env, global, "Promise", &promise)) ||
        !bj_ok(env, napi_get_named_property(env, promise, "prototype", &prototype)) ||
        !bj_ok(env, napi_get_named_property(env, prototype, "then", &then))) return false;

    bj_waiter *waiter = calloc(1, sizeof(*waiter));
    if (!waiter) return bj_oom(env);
    waiter->owners = 1;
    for (size_t i = 0; i < 2; ++i) {
        if (!bj_ok(env, napi_create_function(env, i ? "reject" : "resolve", NAPI_AUTO_LENGTH,
                        i ? bj_rejected : bj_fulfilled, waiter, &handlers[i])) ||
            !bj_ok(env, napi_add_finalizer(env, handlers[i], waiter, bj_release_waiter, NULL, NULL))) {
            bj_release_waiter(env, waiter, NULL);
            return false;
        }
        ++waiter->owners;
    }
    if (!bj_ok(env, napi_call_function(env, value, then, 2, handlers, NULL))) {
        bj_release_waiter(env, waiter, NULL);
        return false;
    }
    cb->channel->waiting = waiter;
    waiter->channel = cb->channel;
    return true;
}

static void bj_dispatch(napi_env env, napi_value fn, void *context, void *data) {
    (void)fn;
    // Node can drain notifications after running the channel finalizer on shutdown.
    if (!env) return;
    bj_channel *channel = context;
    if (data) channel->ended = true;
    // The next call waits for the Promise of this one.
    if (channel->closed || channel->current) return;
    pthread_mutex_lock(&channel->lock);
    bj_request *request = channel->first;
    if (request) {
        channel->first = request->next;
        if (!channel->first) channel->last = NULL;
    } else {
        request = channel->pending;
        channel->notified = false;
    }
    pthread_mutex_unlock(&channel->lock);
    if (!request) {
        if (channel->ended) channel->finish(env, channel->task);
        return;
    }

    channel->current = request;
    bool ok = false;
    if (!channel->stopped && !bj_aborted(channel)) {
        ok = request->invoke(request);
        if (!ok) bj_capture_pending(request, env);
        if (ok && channel->waiting && !bj_aborted(channel)) return;
        bj_detach_waiter(channel);
    }
    bj_resume(channel, ok);
}

static bool bj_channel_open(napi_env env, bj_channel **out) {
    bj_channel *channel = calloc(1, sizeof(*channel));
    if (!channel) return bj_oom(env);
    if (pthread_mutex_init(&channel->lock, NULL) != 0) {
        free(channel);
        return bj_oom(env);
    }
    if (pthread_cond_init(&channel->ready, NULL) != 0) {
        pthread_mutex_destroy(&channel->lock);
        free(channel);
        return bj_oom(env);
    }
    channel->owners = 1;
    *out = channel;
    napi_value name;
    if (!bj_ok(env, napi_create_string_utf8(env, "blood:callback", NAPI_AUTO_LENGTH, &name)) ||
        !bj_ok(env, napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, channel,
                 bj_channel_finalizer, channel, bj_dispatch, &channel->function))) return false;
    channel->owners++;
    return true;
}

static bool bj_worker_callback(napi_env env, napi_value value, const char *name, bj_callback *cb,
                               bj_channel **out, bool awaited, bool (*send)(bj_request *)) {
    if (!bj_read_callback(env, value, name, cb)) return false;
    if (!*out && !bj_channel_open(env, out)) return false;
    if (!bj_ok(env, napi_create_reference(env, value, 1, &cb->reference))) return false;
    if (awaited) {
        cb->receive = bj_receive;
        (*out)->awaited = true;
    }
    cb->function = NULL;
    cb->send = send;
    cb->channel = *out;
    cb->next = (*out)->callbacks;
    (*out)->callbacks = cb;
    return true;
}

static napi_value bj_rethrow_from(napi_env env, bj_channel *channel) {
    napi_value box, error;
    if (bj_ok(env, napi_get_reference_value(env, channel->exception, &box)) &&
        bj_ok(env, napi_get_named_property(env, box, "reason", &error))) bj_rethrow(env, error);
    return NULL;
}

static void bj_close_channel(napi_env env, bj_channel *channel) {
    if (!channel) return;
    bj_stop_channel(channel);
    bj_release_promise(env, channel);
    if (env) {
        for (bj_callback *cb = channel->callbacks; cb; cb = cb->next)
            bj_ok(env, napi_delete_reference(env, cb->reference));
        if (channel->exception) bj_ok(env, napi_delete_reference(env, channel->exception));
    }
    if (channel->function) napi_release_threadsafe_function(channel->function, napi_tsfn_release);
    bj_release_channel(channel);
}

#endif
