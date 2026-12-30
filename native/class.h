#ifndef BLOOD_JS_CLASS_H
#define BLOOD_JS_CLASS_H

#include "runtime.h"

typedef struct {
    bool (*drop)(uint64_t);
} bj_class;

typedef struct {
    uint64_t handle;
    const bj_class *type;
    bool busy;
} bj_instance;

// Each class in each mapped addon has a distinct address, including across rebuilds.
static napi_type_tag bj_tag(const bj_class *type) {
    return (napi_type_tag){ .lower = (uint64_t)(uintptr_t)type, .upper = 0x426c6f6f644a7301ULL };
}

static bool bj_retire(bj_instance *instance) {
    if (!instance->handle) return true;
    if (!instance->type->drop(instance->handle)) return false;
    instance->handle = 0;
    return true;
}

static void bj_finalize(napi_env env, void *data, void *hint) {
    (void)env;
    (void)hint;
    bj_instance *instance = data;
    bj_retire(instance);
    free(instance);
}

static bool bj_new_target(napi_env env, napi_callback_info info, napi_value *receiver) {
    napi_value target;
    if (!bj_ok(env, napi_get_new_target(env, info, &target))) return false;
    if (!target) {
        napi_throw_type_error(env, "ERR_BLOOD_CONSTRUCTOR", "Use new to construct a Blood class.");
        return false;
    }
    return bj_ok(env, napi_get_cb_info(env, info, NULL, NULL, receiver, NULL));
}

static napi_value bj_attach(napi_env env, napi_value receiver, uint64_t handle, const bj_class *type) {
    bj_instance *instance = calloc(1, sizeof(*instance));
    if (!instance) {
        type->drop(handle);
        bj_oom(env);
        return NULL;
    }
    instance->handle = handle;
    instance->type = type;
    napi_type_tag tag = bj_tag(type);
    if (!bj_ok(env, napi_type_tag_object(env, receiver, &tag)) ||
        !bj_ok(env, napi_wrap(env, receiver, instance, bj_finalize, NULL, NULL))) {
        bj_finalize(env, instance, NULL);
        return NULL;
    }
    return receiver;
}

static bj_instance *bj_receiver(napi_env env, napi_callback_info info, bool allow_closed) {
    napi_value receiver;
    void *data;
    if (!bj_ok(env, napi_get_cb_info(env, info, NULL, NULL, &receiver, &data))) return NULL;
    napi_type_tag tag = bj_tag(data);
    bool valid;
    if (!bj_ok(env, napi_check_object_type_tag(env, receiver, &tag, &valid))) return NULL;
    if (!valid) {
        napi_throw_type_error(env, "ERR_BLOOD_RECEIVER", "Call the method on its original Blood class.");
        return NULL;
    }
    void *wrapped;
    if (!bj_ok(env, napi_unwrap(env, receiver, &wrapped))) return NULL;
    bj_instance *instance = wrapped;
    if (!allow_closed && !instance->handle) {
        napi_throw_error(env, "ERR_BLOOD_DISPOSED", "This instance is disposed. Create a new instance.");
        return NULL;
    }
    if (instance->busy) {
        napi_throw_error(env, "ERR_BLOOD_BUSY", "Finish the current method before using this instance.");
        return NULL;
    }
    return instance;
}

static napi_value bj_close(napi_env env, napi_callback_info info) {
    napi_value argv[1];
    if (!bj_args(env, info, 0, argv)) return NULL;
    bj_instance *instance = bj_receiver(env, info, true);
    if (!instance) return NULL;
    if (!bj_retire(instance)) {
        napi_throw_error(env, "ERR_BLOOD_DISPOSE", "Blood could not release the instance.");
        return NULL;
    }
    return bj_make_void(env);
}

static bool bj_define_class(napi_env env, napi_value exports, const char *name, const bj_class *type,
                            napi_callback constructor, napi_property_descriptor *members, size_t count) {
    napi_value global, symbol, dispose, cls;
    if (!bj_ok(env, napi_get_global(env, &global)) ||
        !bj_ok(env, napi_get_named_property(env, global, "Symbol", &symbol)) ||
        !bj_ok(env, napi_get_named_property(env, symbol, "dispose", &dispose))) return false;
    members[count - 1].name = dispose;
    for (size_t i = 0; i < count; i++) members[i].data = (void *)type;
    return bj_ok(env, napi_define_class(env, name, NAPI_AUTO_LENGTH, constructor, NULL, count, members, &cls)) &&
           bj_ok(env, napi_set_named_property(env, exports, name, cls));
}

#endif
