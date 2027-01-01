#ifndef BLOOD_JS_JSON_H
#define BLOOD_JS_JSON_H

#include "runtime.h"

typedef enum { BJ_JSON, BJ_STRINGS, BJ_BOOLEANS } bj_json_kind;

// The argument or field being serialized. A toJSON method can start another Blood call.
static _Thread_local const char *bj_json_name = "value";

// Validate the values being serialized. A separate walk would invoke getters twice.
static inline napi_value bj_json_item(napi_env env, napi_callback_info info) {
    size_t count = 2;
    napi_value argv[2];
    void *kind;
    if (!bj_ok(env, napi_get_cb_info(env, info, &count, argv, NULL, &kind))) return NULL;
    if (count != 2) {
        bj_invalid(env, bj_json_name, "a JSON key and value", false);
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
    bj_invalid(env, bj_json_name, expected, false);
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

// Walk the serialized snapshot so neither accessors nor toJSON run twice.
static bool bj_json_rows(napi_env env, napi_value row, const char *name,
                         bj_json_kind kind, unsigned depth) {
    bool array;
    if (!bj_ok(env, napi_is_array(env, row, &array))) return false;
    if (!array) return bj_invalid(env, name, "an array at the declared depth", false);
    if (depth == 1 && kind == BJ_JSON) return true;
    uint32_t count;
    if (!bj_ok(env, napi_get_array_length(env, row, &count))) return false;
    for (uint32_t i = 0; i < count; i++) {
        napi_handle_scope scope;
        napi_value item;
        if (!bj_ok(env, napi_open_handle_scope(env, &scope))) return false;
        bool ok = bj_ok(env, napi_get_element(env, row, i, &item));
        if (ok && depth > 1) {
            ok = bj_json_rows(env, item, name, kind, depth - 1);
        } else if (ok) {
            napi_valuetype type;
            ok = bj_ok(env, napi_typeof(env, item, &type));
            if (ok && type != (kind == BJ_STRINGS ? napi_string : napi_boolean))
                ok = bj_invalid(env, name, kind == BJ_STRINGS ? "string elements" : "boolean elements", false);
        }
        if (!bj_ok(env, napi_close_handle_scope(env, scope)) || !ok) return false;
    }
    return true;
}

static inline bool bj_read_json(napi_env env, napi_value value, const char *name, bj_bytes *out,
                                bj_json_kind kind, unsigned depth) {
    if (depth) {
        bool array;
        if (!bj_ok(env, napi_is_array(env, value, &array))) return false;
        if (!array) return bj_invalid(env, name, "an array", false);
    }
    napi_value args[2] = {value, NULL};
    bj_json_kind validate = depth > 1 ? BJ_JSON : kind;
    if (!bj_ok(env, napi_create_function(env, NULL, 0, bj_json_item, (void *)(uintptr_t)validate, &args[1]))) return false;
    const char *outer = bj_json_name;
    bj_json_name = name;
    napi_value text = bj_json_call(env, "stringify", 2, args);
    bj_json_name = outer;
    if (!text) return false;
    if (depth > 1 || (depth && kind == BJ_JSON)) {
        napi_value copy = bj_json_call(env, "parse", 1, &text);
        if (!copy || !bj_json_rows(env, copy, name, kind, depth)) return false;
    }
    return bj_read_str(env, text, name, out);
}

static inline napi_value bj_make_json(napi_env env, bj_bytes x) {
    napi_value text = bj_make_str(env, x);
    return text ? bj_json_call(env, "parse", 1, &text) : NULL;
}

#endif
