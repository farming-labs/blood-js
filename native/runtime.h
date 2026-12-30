#ifndef BLOOD_JS_RUNTIME_H
#define BLOOD_JS_RUNTIME_H

#include <float.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <node_api.h>

typedef struct {
    uint8_t *data;
    size_t len;
    bool failed;
} bj_bytes;

static inline bool bj_ok(napi_env env, napi_status status) {
    if (status == napi_ok) return true;

    bool pending;
    if (napi_is_exception_pending(env, &pending) == napi_ok && !pending) {
        napi_throw_error(env, "ERR_BLOOD_NAPI", "Node-API could not complete the native call.");
    }
    return false;
}

static inline napi_value bj_error(napi_env env, const char *code, const char *message) {
    napi_value id, text, error;
    if (!bj_ok(env, napi_create_string_utf8(env, code, NAPI_AUTO_LENGTH, &id)) ||
        !bj_ok(env, napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &text)) ||
        !bj_ok(env, napi_create_error(env, id, text, &error))) return NULL;
    return error;
}

static inline bool bj_args(napi_env env, napi_callback_info info, size_t expected, napi_value *argv) {
    size_t actual = expected;
    if (!bj_ok(env, napi_get_cb_info(env, info, &actual, argv, NULL, NULL))) return false;
    if (actual == expected) return true;

    char message[128];
    snprintf(message, sizeof(message), "Expected %zu argument%s, received %zu.",
             expected, expected == 1 ? "" : "s", actual);
    napi_throw_type_error(env, "ERR_INVALID_ARG_COUNT", message);
    return false;
}

static inline bool bj_invalid(napi_env env, const char *name, const char *expected, bool range) {
    char message[512];
    snprintf(message, sizeof(message), "Pass %s for argument `%.320s`.", expected, name);
    if (range) napi_throw_range_error(env, "ERR_OUT_OF_RANGE", message);
    else napi_throw_type_error(env, "ERR_INVALID_ARG_TYPE", message);
    return false;
}

static inline bool bj_present(napi_env env, napi_value value, bool *present) {
    napi_valuetype type;
    if (!bj_ok(env, napi_typeof(env, value, &type))) return false;
    *present = type != napi_null;
    return true;
}

static inline bool bj_read_bool(napi_env env, napi_value value, const char *name, bool *out) {
    napi_status status = napi_get_value_bool(env, value, out);
    if (status == napi_boolean_expected) return bj_invalid(env, name, "a boolean", false);
    return bj_ok(env, status);
}

static inline bool bj_read_f64(napi_env env, napi_value value, const char *name, double *out) {
    napi_status status = napi_get_value_double(env, value, out);
    if (status == napi_number_expected) return bj_invalid(env, name, "a number", false);
    if (!bj_ok(env, status)) return false;
    return isfinite(*out) || bj_invalid(env, name, "a finite number", true);
}

static inline bool bj_read_f32(napi_env env, napi_value value, const char *name, float *out) {
    double x;
    if (!bj_read_f64(env, value, name, &x)) return false;
    if (fabs(x) > FLT_MAX) return bj_invalid(env, name, "a number in the f32 range", true);
    *out = (float)x;
    return true;
}

// Node's integer getters silently truncate fractions and wrap out-of-range values.
static inline bool bj_read_i32(napi_env env, napi_value value, const char *name, int32_t *out) {
    double x;
    if (!bj_read_f64(env, value, name, &x)) return false;
    if (x < INT32_MIN || x > INT32_MAX || x != (int32_t)x) {
        return bj_invalid(env, name, "an integer between -2147483648 and 2147483647", true);
    }
    *out = (int32_t)x;
    return true;
}

static inline bool bj_read_u32(napi_env env, napi_value value, const char *name, uint32_t *out) {
    double x;
    if (!bj_read_f64(env, value, name, &x)) return false;
    if (x < 0 || x > UINT32_MAX || x != (uint32_t)x) {
        return bj_invalid(env, name, "an integer between 0 and 4294967295", true);
    }
    *out = (uint32_t)x;
    return true;
}

static inline bool bj_read_i64(napi_env env, napi_value value, const char *name, int64_t *out) {
    bool lossless;
    napi_status status = napi_get_value_bigint_int64(env, value, out, &lossless);
    if (status == napi_bigint_expected) return bj_invalid(env, name, "a bigint", false);
    if (!bj_ok(env, status)) return false;
    return lossless || bj_invalid(env, name, "a signed 64-bit bigint", true);
}

static inline bool bj_read_u64(napi_env env, napi_value value, const char *name, uint64_t *out) {
    bool lossless;
    napi_status status = napi_get_value_bigint_uint64(env, value, out, &lossless);
    if (status == napi_bigint_expected) return bj_invalid(env, name, "a bigint", false);
    if (!bj_ok(env, status)) return false;
    return lossless || bj_invalid(env, name, "an unsigned 64-bit bigint", true);
}

static inline bool bj_oom(napi_env env) {
    napi_throw_error(env, "ERR_BLOOD_MEMORY", "The native call ran out of memory.");
    return false;
}

static inline bool bj_read_str(napi_env env, napi_value value, const char *name, bj_bytes *out) {
    size_t len;
    napi_status status = napi_get_value_string_utf8(env, value, NULL, 0, &len);
    if (status == napi_string_expected) return bj_invalid(env, name, "a string", false);
    if (!bj_ok(env, status)) return false;
    if (len == SIZE_MAX) return bj_oom(env);

    char *data = malloc(len + 1);
    if (!data) return bj_oom(env);
    if (!bj_ok(env, napi_get_value_string_utf8(env, value, data, len + 1, &len))) {
        free(data);
        return false;
    }
    *out = (bj_bytes){ .data = (uint8_t *)data, .len = len };
    return true;
}

// A queued worker must never retain a pointer into a JavaScript view.
static inline bool bj_read_bytes(napi_env env, napi_value value, const char *name, bj_bytes *out) {
    bool typed;
    if (!bj_ok(env, napi_is_typedarray(env, value, &typed))) return false;
    if (!typed) return bj_invalid(env, name, "a Uint8Array or Buffer", false);

    napi_typedarray_type kind;
    size_t len;
    void *data;
    napi_value buffer;
    if (!bj_ok(env, napi_get_typedarray_info(env, value, &kind, &len, &data, &buffer, NULL))) {
        return false;
    }
    if (kind != napi_uint8_array) return bj_invalid(env, name, "a Uint8Array or Buffer", false);

    bool ordinary, detached;
    if (!bj_ok(env, napi_is_arraybuffer(env, buffer, &ordinary))) return false;
    if (!ordinary) return bj_invalid(env, name, "an unshared Uint8Array or Buffer", false);
    if (!bj_ok(env, napi_is_detached_arraybuffer(env, buffer, &detached))) return false;
    if (detached || (len && !data)) {
        return bj_invalid(env, name, "an attached Uint8Array or Buffer", false);
    }

    uint8_t *copy = malloc(len ? len : 1);
    if (!copy) return bj_oom(env);
    if (len) memcpy(copy, data, len);
    *out = (bj_bytes){ .data = copy, .len = len };
    return true;
}

// A call-local flag preserves every scalar value, including zero and false.
void bj_none(uint64_t ctx) {
    *(bool *)(uintptr_t)ctx = true;
}

// Called by Blood before its result storage expires, possibly on a worker thread.
void bj_write(uint64_t ctx, const uint8_t *data, size_t len) {
    bj_bytes *out = (bj_bytes *)(uintptr_t)ctx;
    if (out->failed) return;
    uint8_t *copy = len && data ? malloc(len) : NULL;
    if (len && !copy) {
        out->failed = true;
        return;
    }
    if (len) memcpy(copy, data, len);
    free(out->data);
    *out = (bj_bytes){ .data = copy, .len = len };
}

#define BJ_SCALAR(type, ctype, create)                                      \
    static inline napi_value bj_make_##type(napi_env env, ctype x) {        \
        napi_value result;                                                  \
        if (!bj_ok(env, create(env, x, &result))) return NULL;              \
        return result;                                                      \
    }

BJ_SCALAR(i32, int32_t, napi_create_int32)
BJ_SCALAR(u32, uint32_t, napi_create_uint32)
BJ_SCALAR(i64, int64_t, napi_create_bigint_int64)
BJ_SCALAR(u64, uint64_t, napi_create_bigint_uint64)
BJ_SCALAR(f32, float, napi_create_double)
BJ_SCALAR(f64, double, napi_create_double)
BJ_SCALAR(bool, bool, napi_get_boolean)
#undef BJ_SCALAR

static inline napi_value bj_make_null(napi_env env) {
    napi_value result;
    if (!bj_ok(env, napi_get_null(env, &result))) return NULL;
    return result;
}

static inline napi_value bj_make_void(napi_env env) {
    napi_value result;
    if (!bj_ok(env, napi_get_undefined(env, &result))) return NULL;
    return result;
}

static inline napi_value bj_make_str(napi_env env, bj_bytes x) {
    if (x.failed) {
        bj_oom(env);
        return NULL;
    }
    napi_value result;
    const char *data = x.len ? (const char *)x.data : "";
    if (!bj_ok(env, napi_create_string_utf8(env, data, x.len, &result))) return NULL;
    return result;
}

static inline napi_value bj_make_bytes(napi_env env, bj_bytes x) {
    if (x.failed) {
        bj_oom(env);
        return NULL;
    }
    napi_value result;
    const void *data = x.len ? (const void *)x.data : "";
    if (!bj_ok(env, napi_create_buffer_copy(env, x.len, data, NULL, &result))) return NULL;
    return result;
}

#endif
