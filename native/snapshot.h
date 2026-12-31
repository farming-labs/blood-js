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

#if defined(BJ_EAGER_SLICES) && (defined(__APPLE__) || (defined(__linux__) && !defined(__ANDROID__)))
#ifdef __APPLE__
#include <dispatch/dispatch.h>
#else
#include <pthread.h>
#endif

typedef struct {
    uint8_t *dst;
    const uint8_t *src;
    size_t size;
    _Atomic size_t next;
} bj_copy_job;

static void bj_copy_blocks(void *ctx, size_t index) {
    (void)index;
    bj_copy_job *job = ctx;
    const size_t block = 64 * 1024;
    // Claim disjoint blocks so the caller can finish the copy even if a helper starts late.
    for (;;) {
        size_t i = atomic_fetch_add_explicit(&job->next, 1, memory_order_relaxed);
        if (i > (job->size - 1) / block) return;
        size_t offset = i * block;
        size_t left = job->size - offset;
        memcpy(job->dst + offset, job->src + offset, left < block ? left : block);
    }
}

#ifndef __APPLE__
static void *bj_copy_worker(void *ctx) {
    bj_copy_blocks(ctx, 0);
    return NULL;
}
#endif

static void *bj_eager_bytes(void *dst, const void *src, size_t size) {
    if (size < 8 * 1024 * 1024) return memcpy(dst, src, size);
    bj_copy_job job = { .dst = dst, .src = src, .size = size, .next = 0 };
#ifdef __APPLE__
    dispatch_apply_f(3, DISPATCH_APPLY_AUTO, &job, bj_copy_blocks);
#else
    // The host can change its thread defaults. Every helper must be joinable.
    pthread_attr_t attr;
    if (pthread_attr_init(&attr) != 0) return memcpy(dst, src, size);
    pthread_t helpers[2];
    size_t started = 0;
    while (started < 2 && pthread_create(&helpers[started], &attr, bj_copy_worker, &job) == 0)
        ++started;
    pthread_attr_destroy(&attr);
    bj_copy_blocks(&job, 0);
    while (started) pthread_join(helpers[--started], NULL);
#endif
    return dst;
}
#else
#define bj_eager_bytes memcpy
#endif

typedef struct bj_slice {
    bj_vector storage;
    struct bj_slice *next;
    bool eager;
} bj_slice;

static void bj_snapshot_slice(bj_vector *out, const void *data, size_t len, size_t width,
                              bool eager) {
#ifdef __APPLE__
    if (!eager && bj_copy_pages(out, data, len, width)) return;
#endif
    bj_copy_with((uint64_t)(uintptr_t)out, data, len, width, eager ? bj_eager_bytes : memcpy);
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
    bj_snapshot_slice(&result->storage, data, len, width, result->eager);
}

#define BJ_SLICE(tag, type)                                                            \
    void bj_slice_##tag(uint64_t ctx, const type *data, size_t len) {                   \
        bj_copy_slice(ctx, data, len, sizeof(type));                                    \
    }

#ifndef BJ_IMPORTS_ONLY
static inline bool bj_capture_slice(napi_env env, bj_bytes *view, size_t width,
                                    bj_slice *input, bj_slice *result) {
    bj_snapshot_slice(&input->storage, view->data, view->len, width, result->eager);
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
