#ifndef BLOOD_JS_DISPATCH_H
#define BLOOD_JS_DISPATCH_H

#include "callback.h"
#include "abort.h"
#include <pthread.h>

typedef struct bj_waiter {
    unsigned owners;
    struct bj_channel *channel;
} bj_waiter;

// Only one request can be in flight per Blood invocation. The pool thread
// owns its stack frame until the JS thread has returned or closed the channel.
typedef struct bj_channel {
    pthread_mutex_t lock;
    pthread_cond_t ready;
    napi_threadsafe_function function;
    bj_request *pending;
    bj_callback *callbacks;
    bj_cancel *cancel;
    napi_ref exception;
    napi_ref promise;
    bj_waiter *waiting;
    void *task;
    void (*finish)(napi_env, void *);
    bool awaited;
    unsigned owners;
    bool closed;
} bj_channel;

static bool bj_send(bj_request *request) {
    bj_channel *channel = request->callback->channel;
    pthread_mutex_lock(&channel->lock);
    if (!channel->closed) {
        channel->pending = request;
        napi_status status = napi_call_threadsafe_function(channel->function, NULL, napi_tsfn_nonblocking);
        if (status != napi_ok) {
            channel->pending = NULL;
            if (status == napi_closing) channel->function = NULL;
            channel->closed = true;
        }
        while (channel->pending) pthread_cond_wait(&channel->ready, &channel->lock);
    }
    pthread_mutex_unlock(&channel->lock);
    return request->ok;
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

static void bj_stop_channel(void *data) {
    bj_channel *channel = data;
    bj_detach_waiter(channel);
    pthread_mutex_lock(&channel->lock);
    channel->closed = true;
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

static void bj_resume(bj_channel *channel, bj_request *request, bool ok) {
    request->ok = ok && !(channel->cancel && channel->cancel->aborted);
    pthread_mutex_lock(&channel->lock);
    channel->pending = NULL;
    pthread_cond_signal(&channel->ready);
    pthread_mutex_unlock(&channel->lock);
}

static void bj_interrupt(void *data) {
    bj_channel *channel = data;
    // During a synchronous call the JS frame is still using the native request.
    if (!channel->waiting) return;
    bj_detach_waiter(channel);
    bj_resume(channel, channel->pending, false);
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
    bj_request *request = channel->pending;
    bj_detach_waiter(channel);
    bool ok = false;
    if (!fulfilled) bj_capture(request, env, value);
    else if (!(ok = request->consume(request, value))) bj_capture_pending(request, env);
    bj_resume(channel, request, ok);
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
    if (data) {
        channel->finish(env, data);
        return;
    }
    pthread_mutex_lock(&channel->lock);
    bj_request *request = channel->pending;
    pthread_mutex_unlock(&channel->lock);
    if (!request) return;

    bool ok = false;
    if (!channel->cancel || !channel->cancel->aborted) {
        ok = request->invoke(request);
        if (!ok) bj_capture_pending(request, env);
        if (ok && channel->waiting && !(channel->cancel && channel->cancel->aborted)) return;
        bj_detach_waiter(channel);
    }
    bj_resume(channel, request, ok);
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
        !bj_ok(env, napi_create_threadsafe_function(env, NULL, NULL, name, 1, 1, channel,
                 bj_channel_finalizer, channel, bj_dispatch, &channel->function))) return false;
    channel->owners++;
    return true;
}

static bool bj_worker_callback(napi_env env, napi_value value, const char *name,
                               bj_callback *cb, bj_channel **out, bool awaited) {
    if (!bj_read_callback(env, value, name, cb)) return false;
    if (!*out && !bj_channel_open(env, out)) return false;
    if (!bj_ok(env, napi_create_reference(env, value, 1, &cb->reference))) return false;
    if (awaited) {
        cb->receive = bj_receive;
        (*out)->awaited = true;
    }
    cb->function = NULL;
    cb->send = bj_send;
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
