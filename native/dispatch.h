#ifndef BLOOD_JS_DISPATCH_H
#define BLOOD_JS_DISPATCH_H

#include "callback.h"
#include "abort.h"
#include <pthread.h>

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

static void bj_stop_channel(void *data) {
    bj_channel *channel = data;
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

static void bj_channel_finalizer(napi_env env, void *data, void *hint) {
    (void)env;
    (void)hint;
    bj_channel *channel = data;
    bj_stop_channel(channel);
    channel->function = NULL;
    bj_release_channel(channel);
}

static void bj_dispatch(napi_env env, napi_value fn, void *context, void *data) {
    (void)fn;
    (void)data;
    // Node can drain notifications after running the channel finalizer on shutdown.
    if (!env) return;
    bj_channel *channel = context;
    pthread_mutex_lock(&channel->lock);
    bj_request *request = channel->pending;
    pthread_mutex_unlock(&channel->lock);
    if (!request) return;

    if (!channel->cancel || !channel->cancel->aborted) {
        request->ok = request->invoke(request);
        if (!request->ok) {
            // A reference to a one-element array also preserves thrown primitives.
            napi_value error, box;
            if (napi_get_and_clear_last_exception(env, &error) == napi_ok &&
                napi_create_array_with_length(env, 1, &box) == napi_ok &&
                napi_set_element(env, box, 0, error) == napi_ok)
                bj_ok(env, napi_create_reference(env, box, 1, &channel->exception));
        }
        if (channel->cancel && channel->cancel->aborted) request->ok = false;
    }
    pthread_mutex_lock(&channel->lock);
    channel->pending = NULL;
    pthread_cond_signal(&channel->ready);
    pthread_mutex_unlock(&channel->lock);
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
                               bj_callback *cb, bj_channel **out) {
    if (!bj_read_callback(env, value, name, cb)) return false;
    if (!*out && !bj_channel_open(env, out)) return false;
    if (!bj_ok(env, napi_create_reference(env, value, 1, &cb->reference))) return false;
    cb->function = NULL;
    cb->send = bj_send;
    cb->channel = *out;
    cb->next = (*out)->callbacks;
    (*out)->callbacks = cb;
    return true;
}

static void bj_restore_exception(napi_env env, bj_channel *channel) {
    napi_value box, error;
    if (bj_ok(env, napi_get_reference_value(env, channel->exception, &box)) &&
        bj_ok(env, napi_get_element(env, box, 0, &error))) napi_throw(env, error);
}

static void bj_close_channel(napi_env env, bj_channel *channel) {
    if (!channel) return;
    bj_stop_channel(channel);
    if (env) {
        for (bj_callback *cb = channel->callbacks; cb; cb = cb->next)
            bj_ok(env, napi_delete_reference(env, cb->reference));
        if (channel->exception) bj_ok(env, napi_delete_reference(env, channel->exception));
    }
    if (channel->function) napi_release_threadsafe_function(channel->function, napi_tsfn_release);
    bj_release_channel(channel);
}

#endif
