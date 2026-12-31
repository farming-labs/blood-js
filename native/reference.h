#ifndef BLOOD_JS_REFERENCE_H
#define BLOOD_JS_REFERENCE_H

#include "runtime.h"

// Only the owning JS thread touches this registry. Workers receive a slot, never a handle.
typedef struct bj_reference {
    napi_env env;
    napi_ref handle;
    napi_ref values;
    uint64_t slot;
    struct bj_reference *next;
} bj_reference;

// Keep persistent slots separate from JSValue's ascending, call-local slots.
static _Atomic uint64_t bj_next_reference = UINT64_C(1) << 63;
static _Thread_local bj_reference *bj_references[256];

static napi_type_tag bj_reference_tag(napi_env env) {
    return (napi_type_tag){
        .lower = (uint64_t)(uintptr_t)&bj_next_reference,
        .upper = (uint64_t)(uintptr_t)env
    };
}

static void bj_release_reference(napi_env env, bj_reference *ref) {
    if (ref->slot) {
        bj_reference **link = &bj_references[ref->slot % 256];
        while (*link != ref) link = &(*link)->next;
        *link = ref->next;
        ref->slot = 0;
    }
    if (ref->handle) napi_delete_reference(env, ref->handle);
    if (ref->values) napi_delete_reference(env, ref->values);
    ref->handle = NULL;
    ref->values = NULL;
}

static void bj_finalize_reference(napi_env env, void *data, void *hint) {
    (void)hint;
    bj_release_reference(env, data);
    free(data);
}

static napi_value bj_invalid_reference(napi_env env) {
    napi_throw_type_error(env, "ERR_BLOOD_REFERENCE", "Pass a live JSReference from this addon environment.");
    return NULL;
}

static bj_reference *bj_reference_record(napi_env env, napi_value handle, bool allow_closed) {
    napi_valuetype type;
    bool valid = false;
    napi_type_tag tag = bj_reference_tag(env);
    if (!bj_ok(env, napi_typeof(env, handle, &type))) return NULL;
    if (type == napi_external && !bj_ok(env, napi_check_object_type_tag(env, handle, &tag, &valid))) return NULL;
    if (valid) {
        void *data;
        if (!bj_ok(env, napi_get_value_external(env, handle, &data))) return NULL;
        bj_reference *ref = data;
        if (ref->env == env && (allow_closed || ref->slot)) return ref;
    }
    bj_invalid_reference(env);
    return NULL;
}

static inline bool bj_read_reference(napi_env env, napi_value handle, bj_values *values, uint64_t *slot) {
    bj_reference *ref = bj_reference_record(env, handle, false);
    if (!ref) return false;
    *slot = ref->slot;
    uint64_t ignored;
    return bj_retain(env, values, handle, &ignored);
}

static inline napi_value bj_reference_value(napi_env env, uint64_t slot) {
    for (bj_reference *ref = bj_references[slot % 256]; ref; ref = ref->next) {
        if (ref->slot != slot || ref->env != env) continue;
        napi_value handle;
        if (!bj_ok(env, napi_get_reference_value(env, ref->handle, &handle))) return NULL;
        if (handle) return handle;
        break;
    }
    return bj_invalid_reference(env);
}

static napi_value bj_create_reference(napi_env env, napi_callback_info info) {
    napi_value argv[1], global, ctor, map, set, handle;
    if (!bj_args(env, info, 1, argv)) return NULL;
    // A WeakMap keeps the payload strong while its key lives, even when the payload points back to the key.
    if (!bj_ok(env, napi_get_global(env, &global)) ||
        !bj_ok(env, napi_get_named_property(env, global, "WeakMap", &ctor)) ||
        !bj_ok(env, napi_new_instance(env, ctor, 0, NULL, &map)) ||
        !bj_ok(env, napi_get_named_property(env, map, "set", &set))) return NULL;
    bj_reference *ref = calloc(1, sizeof(*ref));
    if (!ref) {
        bj_oom(env);
        return NULL;
    }
    ref->env = env;
    if (!bj_ok(env, napi_create_external(env, ref, bj_finalize_reference, NULL, &handle))) {
        free(ref);
        return NULL;
    }
    napi_value args[] = { handle, argv[0] };
    napi_type_tag tag = bj_reference_tag(env);
    if (!bj_ok(env, napi_call_function(env, map, set, 2, args, NULL)) ||
        !bj_ok(env, napi_create_reference(env, map, 1, &ref->values)) ||
        !bj_ok(env, napi_create_reference(env, handle, 0, &ref->handle)) ||
        !bj_ok(env, napi_type_tag_object(env, handle, &tag))) {
        bj_release_reference(env, ref);
        return NULL;
    }
    ref->slot = atomic_fetch_add_explicit(&bj_next_reference, 1, memory_order_relaxed);
    bj_reference **bucket = &bj_references[ref->slot % 256];
    ref->next = *bucket;
    *bucket = ref;
    return handle;
}

static napi_value bj_get_reference(napi_env env, napi_callback_info info) {
    napi_value argv[1], map, get, value;
    if (!bj_args(env, info, 1, argv)) return NULL;
    bj_reference *ref = bj_reference_record(env, argv[0], false);
    if (!ref || !bj_ok(env, napi_get_reference_value(env, ref->values, &map)) ||
        !bj_ok(env, napi_get_named_property(env, map, "get", &get)) ||
        !bj_ok(env, napi_call_function(env, map, get, 1, argv, &value))) return NULL;
    return value;
}

static napi_value bj_dispose_reference(napi_env env, napi_callback_info info) {
    napi_value argv[1];
    if (!bj_args(env, info, 1, argv)) return NULL;
    bj_reference *ref = bj_reference_record(env, argv[0], true);
    if (!ref) return NULL;
    bj_release_reference(env, ref);
    return bj_make_void(env);
}

#endif
