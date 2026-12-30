#ifndef BLOOD_JS_JSON_H
#define BLOOD_JS_JSON_H

#include "runtime.h"

typedef enum { BJ_JSON, BJ_STRINGS, BJ_BOOLEANS } bj_json_kind;

// Validate the values being serialized. A separate walk would invoke getters twice.
static inline napi_value bj_json_item(napi_env env, napi_callback_info info) {
    size_t count = 2;
    napi_value argv[2];
    void *kind;
    if (!bj_ok(env, napi_get_cb_info(env, info, &count, argv, NULL, &kind))) return NULL;
    if (count != 2) {
        bj_invalid(env, "value", "a JSON key and value", false);
        return NULL;
    }
    napi_valuetype type;
    if (!bj_ok(env, napi_typeof(env, argv[1], &type))) return NULL;
    bool valid = false;
    if ((uintptr_t)kind != BJ_JSON) {
        size_t length;
        if (!bj_ok(env, napi_get_value_string_utf8(env, argv[0], NULL, 0, &length))) return NULL;
        if (!length) {
            if (!bj_ok(env, napi_is_array(env, argv[1], &valid))) return NULL;
        } else {
            valid = type == ((uintptr_t)kind == BJ_STRINGS ? napi_string : napi_boolean);
        }
    } else if (type == napi_number) {
        double n;
        if (!bj_ok(env, napi_get_value_double(env, argv[1], &n))) return NULL;
        valid = isfinite(n);
    } else if (type == napi_object) {
        if (!bj_ok(env, napi_is_array(env, argv[1], &valid))) return NULL;
        if (!valid) {
            napi_value proto, global, object, plain;
            napi_valuetype tag;
            if (!bj_ok(env, napi_get_prototype(env, argv[1], &proto)) ||
                !bj_ok(env, napi_typeof(env, proto, &tag))) return NULL;
            if (tag == napi_null) return argv[1];
            if (!bj_ok(env, napi_get_global(env, &global)) ||
                !bj_ok(env, napi_get_named_property(env, global, "Object", &object)) ||
                !bj_ok(env, napi_get_named_property(env, object, "prototype", &plain)) ||
                !bj_ok(env, napi_strict_equals(env, proto, plain, &valid))) return NULL;
        }
    } else {
        valid = type == napi_null || type == napi_boolean || type == napi_string;
    }
    if (valid) return argv[1];
    const char *expected = (uintptr_t)kind == BJ_STRINGS ? "an array of strings" :
        (uintptr_t)kind == BJ_BOOLEANS ? "an array of booleans" : "a JSON value with finite numbers";
    bj_invalid(env, "value", expected, false);
    return NULL;
}

static inline napi_value bj_json_call(napi_env env, const char *method, size_t count, napi_value *args) {
    napi_value global, json, fn, value;
    if (!bj_ok(env, napi_get_global(env, &global)) ||
        !bj_ok(env, napi_get_named_property(env, global, "JSON", &json)) ||
        !bj_ok(env, napi_get_named_property(env, json, method, &fn)) ||
        !bj_ok(env, napi_call_function(env, json, fn, count, args, &value))) return NULL;
    return value;
}

static inline bool bj_read_json(napi_env env, napi_value value, const char *name, bj_bytes *out,
                                bj_json_kind kind) {
    if (kind != BJ_JSON) {
        bool array;
        if (!bj_ok(env, napi_is_array(env, value, &array))) return false;
        if (!array) return bj_invalid(env, name, "an array", false);
    }
    napi_value args[2] = {value, NULL};
    if (!bj_ok(env, napi_create_function(env, NULL, 0, bj_json_item, (void *)(uintptr_t)kind, &args[1]))) return false;
    napi_value text = bj_json_call(env, "stringify", 2, args);
    return text && bj_read_str(env, text, name, out);
}

static inline napi_value bj_make_json(napi_env env, bj_bytes x) {
    napi_value text = bj_make_str(env, x);
    return text ? bj_json_call(env, "parse", 1, &text) : NULL;
}

#endif
