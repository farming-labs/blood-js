#ifndef BLOOD_JS_CALLBACK_H
#define BLOOD_JS_CALLBACK_H

#include "runtime.h"

typedef struct bj_callback bj_callback;

typedef struct bj_request {
    bj_callback *callback;
    bool (*invoke)(struct bj_request *);
    bool (*consume)(struct bj_request *, napi_value);
    bool ok;
} bj_request;

struct bj_callback {
    napi_env env;
    napi_value function;
    bool failed;
    bj_bytes reply;
    bj_values *values;
    bool (*send)(bj_request *);
    bool (*receive)(bj_request *, napi_value);
    struct bj_channel *channel;
    napi_ref reference;
    bj_callback *next;
};

static inline bool bj_read_callback(napi_env env, napi_value value, const char *name, bj_callback *out) {
    napi_valuetype type;
    if (!bj_ok(env, napi_typeof(env, value, &type))) return false;
    if (type != napi_function) return bj_invalid(env, name, "a function", false);
    *out = (bj_callback){ .env = env, .function = value };
    return true;
}

bool bj_callback_ok(uint64_t ctx) {
    return !((bj_callback *)(uintptr_t)ctx)->failed;
}

bool bj_copy_reply(uint64_t ctx, uint8_t *data, size_t len) {
    bj_callback *cb = (bj_callback *)(uintptr_t)ctx;
    if (len != cb->reply.len || (len && (!data || !cb->reply.data))) return false;
    if (len) memcpy(data, cb->reply.data, len);
    free(cb->reply.data);
    cb->reply = (bj_bytes){0};
    return true;
}

static bool bj_invoke(bj_callback *cb, size_t argc, napi_value *argv, napi_value *out) {
    for (size_t i = 0; i < argc; ++i) if (!argv[i]) return false;
    napi_value receiver, function = cb->function;
    if (cb->reference && !bj_ok(cb->env, napi_get_reference_value(cb->env, cb->reference, &function))) return false;
    return bj_ok(cb->env, napi_get_undefined(cb->env, &receiver)) &&
           bj_ok(cb->env, napi_call_function(cb->env, receiver, function, argc, argv, out));
}

#endif
