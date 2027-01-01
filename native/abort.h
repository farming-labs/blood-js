#ifndef BLOOD_JS_ABORT_H
#define BLOOD_JS_ABORT_H

#include "runtime.h"

// Node and the caller can both retain a listener after a task has finished.
// The JS function and the native call each own one reference on the JS thread.
typedef struct {
    unsigned owners;
    napi_ref subscription;
    napi_async_work work;
    napi_deferred deferred;
    void (*interrupt)(void *);
    void *context;
    bool aborted;
} bj_cancel;

static void bj_release_listener(napi_env env, void *data, void *hint) {
    (void)env;
    (void)hint;
    bj_cancel *cancel = data;
    if (--cancel->owners == 0) free(cancel);
}

static napi_value bj_abort_error(napi_env env) {
    napi_value code, message, error, name;
    if (!bj_ok(env, napi_create_string_utf8(env, "ERR_BLOOD_CANCELLED", NAPI_AUTO_LENGTH, &code)) ||
        !bj_ok(env, napi_create_string_utf8(env, "The Blood call was aborted.", NAPI_AUTO_LENGTH, &message)) ||
        !bj_ok(env, napi_create_error(env, code, message, &error)) ||
        !bj_ok(env, napi_create_string_utf8(env, "AbortError", NAPI_AUTO_LENGTH, &name)) ||
        !bj_ok(env, napi_set_named_property(env, error, "name", name))) return NULL;
    return error;
}

static napi_value bj_abort(napi_env env, napi_callback_info info) {
    void *data;
    if (!bj_ok(env, napi_get_cb_info(env, info, NULL, NULL, NULL, &data))) return NULL;
    bj_cancel *cancel = data;
    if (cancel->aborted) return bj_make_void(env);
    cancel->aborted = true;
    if (cancel->deferred) {
        // A running job cannot be stopped. Completion still owns all buffers in both cases.
        napi_status status = cancel->work ? napi_cancel_async_work(env, cancel->work) : napi_ok;
        napi_value error = bj_abort_error(env);
        if (!error || !bj_ok(env, napi_reject_deferred(env, cancel->deferred, error))) {
            cancel->aborted = false;
            return NULL;
        }
        if (cancel->interrupt) cancel->interrupt(cancel->context);
        if (status != napi_generic_failure && !bj_ok(env, status)) return NULL;
    }
    return bj_make_void(env);
}

static bool bj_async_args(napi_env env, napi_callback_info info, size_t min, size_t max, napi_value *argv) {
    size_t actual = max + 1;
    if (!bj_ok(env, napi_get_cb_info(env, info, &actual, argv, NULL, NULL))) return false;
    if (actual >= min && actual <= max) {
        argv[max] = NULL;
        return true;
    }
    if (actual == max + 1) {
        napi_valuetype type;
        if (!bj_ok(env, napi_typeof(env, argv[max], &type))) return false;
        if (type == napi_undefined) argv[max] = NULL;
        if (type == napi_undefined || type == napi_object) return true;
    }
    return bj_args_between(env, info, min, max, argv);
}

static bool bj_check_abort(napi_env env, bj_cancel *cancel) {
    if (!cancel || !cancel->aborted) return true;
    napi_value error = bj_abort_error(env);
    if (error) napi_throw(env, error);
    return false;
}

static bool bj_watch(napi_env env, napi_value signal, bj_cancel **out) {
    if (!signal) return true;
    napi_value global, ctor, flag;
    bool valid, aborted;
    if (!bj_ok(env, napi_get_global(env, &global)) ||
        !bj_ok(env, napi_get_named_property(env, global, "AbortSignal", &ctor)) ||
        !bj_ok(env, napi_instanceof(env, signal, ctor, &valid))) return false;
    if (!valid) return bj_invalid(env, "signal", "an AbortSignal", false);
    if (!bj_ok(env, napi_get_named_property(env, signal, "aborted", &flag)) ||
        !bj_read_bool(env, flag, "signal.aborted", &aborted)) return false;
    bj_cancel *cancel = calloc(1, sizeof(*cancel));
    if (!cancel) return bj_oom(env);
    *out = cancel;
    cancel->owners = 1;
    cancel->aborted = aborted;
    if (aborted) return bj_check_abort(env, cancel);

    napi_value process, get_builtin, id, events, listen, listener, subscription;
    if (!bj_ok(env, napi_get_named_property(env, global, "process", &process)) ||
        !bj_ok(env, napi_get_named_property(env, process, "getBuiltinModule", &get_builtin)) ||
        !bj_ok(env, napi_create_string_utf8(env, "node:events", NAPI_AUTO_LENGTH, &id)) ||
        !bj_ok(env, napi_call_function(env, process, get_builtin, 1, &id, &events)) ||
        !bj_ok(env, napi_get_named_property(env, events, "addAbortListener", &listen)) ||
        !bj_ok(env, napi_create_function(env, "abort", NAPI_AUTO_LENGTH, bj_abort, cancel, &listener)) ||
        !bj_ok(env, napi_add_finalizer(env, listener, cancel, bj_release_listener, NULL, NULL))) return false;
    cancel->owners++;
    napi_value args[] = {signal, listener};
    return bj_ok(env, napi_call_function(env, events, listen, 2, args, &subscription)) &&
           bj_ok(env, napi_create_reference(env, subscription, 1, &cancel->subscription));
}

static bool bj_unwatch(napi_env env, bj_cancel *cancel) {
    if (!cancel) return true;
    cancel->work = NULL;
    cancel->deferred = NULL;
    cancel->interrupt = NULL;
    cancel->context = NULL;
    bool ok = true;
    if (env && cancel->subscription) {
        napi_value global, symbol, key, subscription, dispose;
        ok = bj_ok(env, napi_get_global(env, &global)) &&
             bj_ok(env, napi_get_named_property(env, global, "Symbol", &symbol)) &&
             bj_ok(env, napi_get_named_property(env, symbol, "dispose", &key)) &&
             bj_ok(env, napi_get_reference_value(env, cancel->subscription, &subscription)) &&
             bj_ok(env, napi_get_property(env, subscription, key, &dispose)) &&
             bj_ok(env, napi_call_function(env, subscription, dispose, 0, NULL, NULL));
        ok = bj_ok(env, napi_delete_reference(env, cancel->subscription)) && ok;
    }
    bj_release_listener(env, cancel, NULL);
    return ok;
}

#endif
