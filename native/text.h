#ifndef BLOOD_JS_TEXT_H
#define BLOOD_JS_TEXT_H

#include "runtime.h"

static inline bool bj_read_units(napi_env env, napi_value value, const char *name, bj_bytes *out,
                                 bool wide) {
    size_t len;
    napi_status status = napi_get_value_string_utf16(env, value, NULL, 0, &len);
    if (status == napi_string_expected) return bj_invalid(env, name, "a string", false);
    if (!bj_ok(env, status)) return false;
    if (len >= SIZE_MAX / sizeof(char16_t)) return bj_oom(env);
    char16_t *data = malloc((len + 1) * sizeof(*data));
    if (!data) return bj_oom(env);
    if (!bj_ok(env, napi_get_value_string_utf16(env, value, data, len + 1, &len))) {
        free(data);
        return false;
    }
    // Node's Latin-1 reader silently truncates code units. Validate before narrowing.
    if (!wide) {
        for (size_t i = 0; i < len; ++i) {
            if (data[i] > UINT8_MAX) {
                free(data);
                return bj_invalid(env, name, "a Latin-1 string", true);
            }
            ((unsigned char *)data)[i] = (unsigned char)data[i];
        }
    }
    *out = (bj_bytes){ .data = data, .len = len };
    return true;
}

static inline napi_value bj_make_units(napi_env env, bj_bytes text, bool wide) {
    if (text.failed) {
        bj_oom(env);
        return NULL;
    }
    napi_value value;
    const char16_t empty = 0;
    napi_status status = wide
        ? napi_create_string_utf16(env, text.len ? text.data : &empty, text.len, &value)
        : napi_create_string_latin1(env, text.len ? text.data : "", text.len, &value);
    return bj_ok(env, status) ? value : NULL;
}

static inline napi_value bj_path_conversion(napi_env env, const char *module, const char *method,
                                           napi_value value) {
    napi_value global, process, load, name, builtin, fn, result;
    if (!bj_ok(env, napi_get_global(env, &global)) ||
        !bj_ok(env, napi_get_named_property(env, global, "process", &process)) ||
        !bj_ok(env, napi_get_named_property(env, process, "getBuiltinModule", &load)) ||
        !bj_ok(env, napi_create_string_utf8(env, module, NAPI_AUTO_LENGTH, &name)) ||
        !bj_ok(env, napi_call_function(env, process, load, 1, &name, &builtin)) ||
        !bj_ok(env, napi_get_named_property(env, builtin, method, &fn)) ||
        !bj_ok(env, napi_call_function(env, builtin, fn, 1, &value, &result))) return NULL;
    return result;
}

static inline bool bj_read_path(napi_env env, napi_value value, const char *name, bj_bytes *out) {
    napi_valuetype type;
    bool typed;
    if (!bj_ok(env, napi_typeof(env, value, &type)) ||
        !bj_ok(env, napi_is_typedarray(env, value, &typed))) return false;
    if (typed) {
        bool valid;
        napi_value utf8 = bj_path_conversion(env, "node:buffer", "isUtf8", value);
        if (!utf8 || !bj_ok(env, napi_get_value_bool(env, utf8, &valid))) return false;
        if (!valid) return bj_invalid(env, name, "a UTF-8 path", false);
        if (!bj_read_array(env, value, name, out, napi_uint8_array, 1, "a Uint8Array")) return false;
    } else {
        if (type != napi_string) value = bj_path_conversion(env, "node:url", "fileURLToPath", value);
        if (!value || !bj_read_str(env, value, name, out)) return false;
    }
    if (out->len && memchr(out->data, 0, out->len))
        return bj_invalid(env, name, "a path without NUL bytes", false);
    return true;
}

#endif
