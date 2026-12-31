#include <assert.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#ifdef __APPLE__
#include <dispatch/dispatch.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#elif defined(__linux__) && !defined(__ANDROID__)
#include <errno.h>
#include <pthread.h>

static int start_helper(pthread_t *thread, const pthread_attr_t *attr,
                        void *(*work)(void *), void *job) {
    static size_t attempts;
    int state;
    assert(attr && pthread_attr_getdetachstate(attr, &state) == 0);
    assert(state == PTHREAD_CREATE_JOINABLE);
    // Refuse the second helper to exercise the caller's share of the copy.
    if (++attempts == 2) return EAGAIN;
    return pthread_create(thread, attr, work, job);
}

#define pthread_create start_helper
#endif

static _Atomic size_t copied;
static bool fail_allocation;

static void *count_bytes(void *dst, const void *src, size_t len) {
    atomic_fetch_add_explicit(&copied, len, memory_order_relaxed);
    return memcpy(dst, src, len);
}

static void *allocate(size_t size) {
    return fail_allocation ? NULL : malloc(size);
}

#define BJ_EAGER_SLICES
#undef memcpy
#define memcpy count_bytes
#define malloc allocate
#include "snapshot.h"
#undef memcpy
#undef malloc

NAPI_MODULE_INIT() {
    // An ordinary byte comparison cannot distinguish an eager copy from a page snapshot.
    const size_t size = 8 * 1024 * 1024 + 13;
    uint8_t *base = malloc(size + 1);
    assert(base);
    uint8_t *src = base + 1;
    for (size_t i = 0; i < size; ++i) src[i] = i % 251;
    bj_slice result = { .eager = true };
    bj_slice input = {0};
    bj_bytes view = { .data = src, .len = size };
    assert(bj_capture_slice(env, &view, 1, &input, &result));
    assert(copied == size && !input.storage.owner && view.data != src);
    assert(!memcmp(view.data, src, size));

    bj_copy_slice((uintptr_t)&result, view.data, size, 1);
    assert(copied == size && !bj_vector_bytes(&input.storage).data);
    assert(bj_vector_bytes(&result.storage).data == view.data);
    bj_release_vector(&result.storage, bj_finalize_slice);

    result = (bj_slice){ .eager = true };
    bj_copy_slice((uintptr_t)&result, src, size, 1);
    assert(copied == size * 2 && !result.storage.owner);
    assert(!memcmp(bj_vector_bytes(&result.storage).data, src, size));
    bj_release_vector(&result.storage, bj_finalize_slice);

    fail_allocation = true;
    result = (bj_slice){ .eager = true };
    bj_copy_slice((uintptr_t)&result, src, size, 1);
    assert(copied == size * 2 && bj_vector_bytes(&result.storage).failed);
    free(base);
    return exports;
}
