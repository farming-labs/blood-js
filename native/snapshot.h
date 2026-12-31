#ifndef BLOOD_JS_SNAPSHOT_H
#define BLOOD_JS_SNAPSHOT_H

#include "vector.h"

#ifdef __APPLE__
#include <mach/mach.h>
#include <mach/mach_vm.h>

static bool bj_copy_pages(bj_vector *out, const void *data, size_t len, size_t width) {
    if (!data || len > SIZE_MAX / width) return false;
    size_t bytes = len * width;
    size_t mask = vm_page_mask;
    if (bytes < 2 * 1024 * 1024 || bytes / 2 <= mask || bytes > SIZE_MAX - 2 * mask)
        return false;

    // Match the source's page offset without exposing any bytes outside the selection.
    size_t offset = (uintptr_t)data & mask;
    size_t head = (-offset) & mask;
    size_t middle = (bytes - head) & ~mask;
    size_t span = bytes + offset;
    mach_port_t task = mach_task_self();
    mach_vm_address_t base = 0;
    if (mach_vm_allocate(task, &base, span, VM_FLAGS_ANYWHERE) != KERN_SUCCESS) return false;
    uint8_t *dst = (uint8_t *)(uintptr_t)base + offset;
    const uint8_t *src = data;
    if (mach_vm_copy(task, (uintptr_t)(src + head), middle, (uintptr_t)(dst + head)) != KERN_SUCCESS) {
        mach_vm_deallocate(task, base, span);
        return false;
    }
    if (head) memcpy(dst, src, head);
    size_t tail = head + middle;
    if (tail < bytes) memcpy(dst + tail, src + tail, bytes - tail);
    out->view = (bj_bytes){ .data = dst, .len = len };
    out->owner = span;
    return true;
}
#endif

typedef struct bj_slice {
    bj_vector storage;
    struct bj_slice *next;
} bj_slice;

static void bj_snapshot_slice(bj_vector *out, const void *data, size_t len, size_t width) {
#ifdef __APPLE__
    if (bj_copy_pages(out, data, len, width)) return;
#endif
    bj_copy((uint64_t)(uintptr_t)out, data, len, width);
}

static void bj_copy_slice(uint64_t ctx, const void *data, size_t len, size_t width) {
    bj_slice *result = (bj_slice *)(uintptr_t)ctx;
    // Only private inputs of the result's element type are on this call's list.
    for (bj_slice *input = result->next; input; input = input->next) {
        bj_bytes view = bj_vector_bytes(&input->storage);
        if (len && view.data == data && view.len == len) {
            result->storage = input->storage;
            input->storage = (bj_vector){0};
            return;
        }
    }
    bj_snapshot_slice(&result->storage, data, len, width);
}

#define BJ_SLICE(tag, type)                                                            \
    void bj_slice_##tag(uint64_t ctx, const type *data, size_t len) {                   \
        bj_copy_slice(ctx, data, len, sizeof(type));                                    \
    }

#ifndef BJ_IMPORTS_ONLY
static inline bool bj_capture_slice(napi_env env, bj_bytes *view, size_t width,
                                    bj_slice *input, bj_slice *result) {
    bj_snapshot_slice(&input->storage, view->data, view->len, width);
    *view = bj_vector_bytes(&input->storage);
    if (view->failed) return bj_oom(env);
    input->next = result->next;
    result->next = input;
    return true;
}

static void bj_finalize_slice(napi_env env, void *data, void *hint) {
    (void)env;
#ifdef __APPLE__
    if (hint) {
        uintptr_t base = (uintptr_t)data & ~(uintptr_t)vm_page_mask;
        mach_vm_deallocate(mach_task_self(), base, (uintptr_t)hint);
        return;
    }
#else
    (void)hint;
#endif
    free(data);
}
#endif
#endif
