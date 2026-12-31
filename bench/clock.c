#define _POSIX_C_SOURCE 200809L
#include <node_api.h>
#include <time.h>

static napi_value now(napi_env env, napi_callback_info info) {
    (void)info;
    struct timespec time;
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &time) != 0) {
        napi_throw_error(env, "ERR_BENCH_CLOCK", "Cannot read the calling thread's CPU clock.");
        return NULL;
    }
    napi_value result;
    if (napi_create_double(env, time.tv_sec * 1e9 + time.tv_nsec, &result) != napi_ok) {
        napi_throw_error(env, "ERR_BENCH_CLOCK", "Cannot convert the CPU time to nanoseconds.");
        return NULL;
    }
    return result;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    if (napi_create_function(env, "now", NAPI_AUTO_LENGTH, now, NULL, &fn) != napi_ok) {
        napi_throw_error(env, "ERR_BENCH_CLOCK", "Cannot initialize the CPU clock.");
        return NULL;
    }
    return fn;
}
