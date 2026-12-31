#ifndef BLOOD_JS_OPAQUE_H
#define BLOOD_JS_OPAQUE_H

#include "runtime.h"

typedef enum {
    BJ_JSValue, BJ_JSSymbol, BJ_JSObject, BJ_JSGlobal, BJ_JSNull, BJ_JSUndefined, BJ_JSBigInt
} bj_opaque_kind;

// A slot is meaningful only to its invocation. Blood can put the same slot in
// another wrapper, so check its actual JS value on each crossing.
static inline bool bj_check_opaque(napi_env env, napi_value value, bj_opaque_kind kind, const char *path) {
    if (kind == BJ_JSValue) return true;
    napi_valuetype type;
    if (!bj_ok(env, napi_typeof(env, value, &type))) return false;
    const char *expected;
    switch (kind) {
    case BJ_JSSymbol:
        if (type == napi_symbol) return true;
        expected = "a symbol";
        break;
    case BJ_JSBigInt:
        if (type == napi_bigint) return true;
        expected = "a bigint";
        break;
    case BJ_JSObject:
        if (type == napi_object || type == napi_function) return true;
        expected = "an object or function";
        break;
    case BJ_JSGlobal: {
        napi_value global;
        bool same;
        if (!bj_ok(env, napi_get_global(env, &global)) ||
            !bj_ok(env, napi_strict_equals(env, value, global, &same))) return false;
        if (same) return true;
        expected = "the current globalThis";
        break;
    }
    case BJ_JSNull:
        if (type == napi_null) return true;
        expected = "null";
        break;
    case BJ_JSUndefined:
        if (type == napi_undefined) return true;
        expected = "undefined";
        break;
    default:
        expected = "a declared JavaScript value";
    }
    if (path) return bj_invalid(env, path, expected, false);
    char message[160];
    snprintf(message, sizeof(message), "Blood returned the wrong JavaScript value. Return %s from this invocation.", expected);
    napi_throw_error(env, "ERR_BLOOD_VALUE", message);
    return false;
}

static inline bool bj_read_opaque(napi_env env, napi_value value, const char *path, uint64_t *out,
                                  bj_values *values, bj_opaque_kind kind) {
    return bj_check_opaque(env, value, kind, path) && bj_retain(env, values, value, out);
}

static inline napi_value bj_make_opaque(napi_env env, bj_values *values, uint64_t slot, bj_opaque_kind kind) {
    napi_value value = bj_lookup(env, values, slot);
    return value && bj_check_opaque(env, value, kind, NULL) ? value : NULL;
}

#endif
