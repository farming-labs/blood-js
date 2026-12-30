#ifndef BLOOD_JS_CALLBACK_H
#define BLOOD_JS_CALLBACK_H

#include "runtime.h"

// The callback is borrowed only for the duration of the synchronous export.
typedef struct {
    napi_env env;
    napi_value function;
    bool failed;
} bj_callback;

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

static bool bj_invoke(bj_callback *cb, size_t argc, napi_value *argv, napi_value *out) {
    for (size_t i = 0; i < argc; ++i) if (!argv[i]) return false;
    napi_value receiver;
    return bj_ok(cb->env, napi_get_undefined(cb->env, &receiver)) &&
           bj_ok(cb->env, napi_call_function(cb->env, receiver, cb->function, argc, argv, out));
}

#endif
