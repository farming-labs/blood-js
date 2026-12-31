#ifndef BLOOD_JS_VECTOR_H
#define BLOOD_JS_VECTOR_H

#include "runtime.h"

typedef struct {
    // The first member accepts a staged copy when Blood has no free handle.
    bj_slot slot;
    // A trap or a full handle table leaves this view unowned and unusable.
    bj_bytes view;
    // The finalizer receives a Blood handle or the byte size of a private mapping.
    uint64_t owner;
} bj_vector;

static inline bj_bytes bj_vector_bytes(const bj_vector *result) {
    return result->owner ? result->view : result->slot.bytes;
}

#define BJ_VECTOR(tag, type)                                                          \
    void bj_view_##tag(uint64_t context, type *data, size_t len) {                    \
        bj_vector *result = (bj_vector *)(uintptr_t)context;                          \
        result->view = (bj_bytes){ .data = data, .len = len };                        \
    }                                                                                 \
    BJ_VECTOR_FINALIZER(tag)

#ifdef BJ_IMPORTS_ONLY
#define BJ_VECTOR_FINALIZER(tag)
#else
_Static_assert(sizeof(uintptr_t) >= sizeof(uint64_t), "Blood vector handles need a 64-bit host.");

#define BJ_VECTOR_FINALIZER(tag)                                                       \
    static void bj_finalize_##tag(napi_env env, void *data, void *hint) {              \
        (void)env;                                                                     \
        if (hint) bj_vector_drop_##tag((uint64_t)(uintptr_t)hint);                     \
        else free(data);                                                               \
    }

static void bj_release_vector(bj_vector *result, napi_finalize finalize) {
    if (result->owner) finalize(NULL, result->view.data, (void *)(uintptr_t)result->owner);
    else if (result->slot.bytes.data) free(result->slot.bytes.data);
}

static napi_value bj_vector_result(napi_env env, bj_vector *result, napi_typedarray_type kind,
                                   size_t width, napi_finalize finalize) {
    bj_bytes bytes = bj_vector_bytes(result);
    if (bytes.failed || !bytes.len) return bj_make_array(env, bytes, kind, width);
    if (bytes.len > SIZE_MAX / width || !bytes.data) {
        bj_oom(env);
        return NULL;
    }

    napi_value buffer;
    napi_status status = napi_create_external_buffer(env, bytes.len * width, bytes.data,
        finalize, (void *)(uintptr_t)result->owner, &buffer);
    if (status == napi_no_external_buffers_allowed) {
        napi_throw_error(env, "ERR_BLOOD_EXTERNAL_BUFFER",
                         "This runtime forbids external buffers. Remove `@js external` and rebuild.");
        return NULL;
    }
    if (!bj_ok(env, status)) return NULL;
    // Node owns the allocation even if creating the typed view fails.
    *result = (bj_vector){0};
    if (kind == napi_uint8_array) return buffer;

    napi_value store, view;
    if (!bj_ok(env, napi_get_typedarray_info(env, buffer, NULL, NULL, NULL, &store, NULL)) ||
        !bj_ok(env, napi_create_typedarray(env, kind, bytes.len, store, 0, &view))) return NULL;
    return view;
}
#endif
#endif
