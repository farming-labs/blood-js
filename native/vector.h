#ifndef BLOOD_JS_VECTOR_H
#define BLOOD_JS_VECTOR_H

#include "runtime.h"

typedef struct {
    // The first member accepts bj_write_u8 when Blood has no free handle.
    bj_slot slot;
    uint64_t owner;
} bj_vector;

// Blood keeps the vector boxed. A pool worker only records the writable view.
void bj_adopt(uint64_t context, uint64_t owner, uint8_t *data, size_t len) {
    bj_vector *result = (bj_vector *)(uintptr_t)context;
    result->owner = owner;
    result->slot.bytes = (bj_bytes){ .data = data, .len = len };
}

#ifndef BJ_IMPORTS_ONLY
_Static_assert(sizeof(uintptr_t) >= sizeof(uint64_t), "Blood vector handles need a 64-bit host.");

static void bj_finalize_vector(napi_env env, void *data, void *hint) {
    (void)env;
    if (hint) bj_vector_drop((uint64_t)(uintptr_t)hint);
    else free(data);
}

static void bj_release_vector(bj_vector *result) {
    bj_finalize_vector(NULL, result->slot.bytes.data, (void *)(uintptr_t)result->owner);
}

static napi_value bj_vector_result(napi_env env, bj_vector *result) {
    bj_bytes bytes = result->slot.bytes;
    if (bytes.failed || !bytes.len) return bj_make_array(env, bytes, napi_uint8_array, 1);

    napi_value buffer;
    napi_status status = napi_create_external_buffer(env, bytes.len, bytes.data,
        bj_finalize_vector, (void *)(uintptr_t)result->owner, &buffer);
    if (status == napi_no_external_buffers_allowed) {
        napi_throw_error(env, "ERR_BLOOD_EXTERNAL_BUFFER",
                         "This runtime forbids external buffers. Remove `@js external` and rebuild.");
        return NULL;
    }
    if (!bj_ok(env, status)) return NULL;
    // The backing store now owns the handle, even if the original Buffer is collected.
    *result = (bj_vector){0};
    return buffer;
}
#endif
#endif
