#ifndef BLOOD_JS_CALLBACK_H
#define BLOOD_JS_CALLBACK_H

#include "runtime.h"

typedef struct bj_callback bj_callback;

typedef struct bj_request {
    bj_callback *callback;
    bool (*invoke)(struct bj_request *);
    bool (*consume)(struct bj_request *, napi_value);
    bool ok;
    // Copies a call that Blood does not wait for, with everything that its arguments point to.
    struct bj_request *(*copy)(const struct bj_request *);
    struct bj_request *next;
    size_t size;
} bj_request;

struct bj_callback {
    napi_env env;
    napi_value function;
    bool failed;
    // Blood can call JavaScript again after a failure, so the exception waits here.
    napi_value *exception;
    // Blood only gets the message of an exception, and goes on.
    bool caught;
    bj_bytes problem;
    bj_bytes reply;
    bj_values *values;
    bool (*send)(bj_request *);
    bool (*receive)(bj_request *, napi_value);
    struct bj_channel *channel;
    napi_ref reference;
    bj_callback *next;
};

// A frame and the bytes of its arguments share one allocation.
static inline void *bj_copy_frame(const bj_request *request, size_t frame, size_t bytes) {
    bj_request *copy = malloc(frame + bytes);
    if (!copy) return NULL;
    memcpy(copy, request, frame);
    copy->next = NULL;
    copy->size = frame + bytes;
    return copy;
}

#define BJ_ALIGNED(size) (((size) + 7) & ~(size_t)7)

static inline const void *bj_copy_bytes(uint8_t **end, const void *data, size_t size) {
    uint8_t *copy = *end;
    if (size) memcpy(copy, data, size);
    *end += BJ_ALIGNED(size);
    return copy;
}

static inline bool bj_read_callback(napi_env env, napi_value value, const char *name, bj_callback *out) {
    napi_valuetype type;
    if (!bj_ok(env, napi_typeof(env, value, &type))) return false;
    if (type != napi_function) return bj_invalid(env, name, "a function", false);
    *out = (bj_callback){ .env = env, .function = value };
    return true;
}

bool bj_callback_ok(uint64_t ctx) {
    return !((bj_callback *)(uintptr_t)ctx)->failed;
}

bool bj_copy_reply(uint64_t ctx, uint8_t *data, size_t len) {
    bj_callback *cb = (bj_callback *)(uintptr_t)ctx;
    if (len != cb->reply.len || (len && (!data || !cb->reply.data))) return false;
    if (len) memcpy(data, cb->reply.data, len);
    free(cb->reply.data);
    cb->reply = (bj_bytes){0};
    return true;
}

static void bj_say(bj_callback *cb, const char *text) {
    size_t len = strlen(text);
    uint8_t *data = malloc(len);
    if (!data) return;
    memcpy(data, text, len);
    cb->problem = (bj_bytes){ .data = data, .len = len };
}

// Blood copies the message like any other reply.
uint64_t bj_problem(uint64_t ctx) {
    bj_callback *cb = (bj_callback *)(uintptr_t)ctx;
    // The callback has not thrown if an aborted call no longer runs it.
    if (!cb->problem.data) bj_say(cb, "The call was aborted.");
    free(cb->reply.data);
    cb->reply = cb->problem;
    cb->problem = (bj_bytes){0};
    return cb->reply.len;
}

static napi_value bj_rethrow(napi_env env, napi_value error) {
    bj_ok(env, napi_throw(env, error));
    return NULL;
}

// Reading the message can run more JavaScript, which can throw as well.
static void bj_explain(bj_callback *cb, napi_value error) {
    napi_env env = cb->env;
    napi_value text, ignored;
    napi_valuetype type = napi_undefined;
    napi_status status = napi_get_named_property(env, error, "message", &text);
    if (status == napi_ok) status = napi_typeof(env, text, &type);
    // Node also throws an error of its own for `undefined` and `null`, which have no properties.
    if (status == napi_object_expected || (status == napi_ok && type != napi_string)) {
        napi_get_and_clear_last_exception(env, &ignored);
        status = napi_coerce_to_string(env, error, &text);
    }
    if (status != napi_ok || !bj_read_str(env, text, "message", &cb->problem))
        bj_say(cb, "The callback threw a value without a message.");
    napi_get_and_clear_last_exception(env, &ignored);
}

// A worker sends the request to the JS thread, which also keeps the exception.
static void bj_call_back(bj_callback *cb, bj_request *request) {
    cb->failed = !(cb->send ? cb->send(request) : request->invoke(request));
    if (!cb->failed || cb->send) return;
    napi_env env = cb->env;
    napi_value error;
    if (cb->caught) {
        // Blood can go through many failures in one call, so release each of them.
        napi_handle_scope scope;
        if (!bj_ok(env, napi_open_handle_scope(env, &scope))) return;
        if (bj_ok(env, napi_get_and_clear_last_exception(env, &error))) bj_explain(cb, error);
        bj_ok(env, napi_close_handle_scope(env, scope));
    } else if (cb->exception && bj_ok(env, napi_get_and_clear_last_exception(env, &error)) &&
               !*cb->exception) {
        *cb->exception = error;
    }
}

static bool bj_invoke(bj_callback *cb, size_t argc, napi_value *argv, napi_value *out) {
    for (size_t i = 0; i < argc; ++i) if (!argv[i]) return false;
    napi_value receiver, function = cb->function;
    if (cb->reference && !bj_ok(cb->env, napi_get_reference_value(cb->env, cb->reference, &function))) return false;
    return bj_ok(cb->env, napi_get_undefined(cb->env, &receiver)) &&
           bj_ok(cb->env, napi_call_function(cb->env, receiver, function, argc, argv, out));
}

#endif
