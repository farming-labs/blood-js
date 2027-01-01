#ifndef BLOOD_JS_CLASS_H
#define BLOOD_JS_CLASS_H

#include "runtime.h"

typedef struct {
    bool (*drop)(uint64_t);
    bool external;
    bool factories;
    const char *iterator;
} bj_class;

typedef struct {
    const bj_class *type;
    napi_env env;
    napi_ref constructor;
    napi_ref marker;
} bj_binding;

static void bj_free_binding(void *data) {
    bj_binding *binding = data;
    if (binding->constructor) napi_delete_reference(binding->env, binding->constructor);
    if (binding->marker) napi_delete_reference(binding->env, binding->marker);
    free(binding);
}

// A strong reference belongs to this environment, never to the shared native image.
static bool bj_factory_receiver(napi_env env, napi_callback_info info, napi_value *receiver) {
    void *data;
    napi_value ctor, marker;
    if (!bj_ok(env, napi_get_cb_info(env, info, NULL, NULL, NULL, &data))) return false;
    const bj_binding *binding = data;
    return bj_ok(env, napi_get_reference_value(env, binding->constructor, &ctor)) &&
           bj_ok(env, napi_get_reference_value(env, binding->marker, &marker)) &&
           bj_ok(env, napi_new_instance(env, ctor, 1, &marker, receiver));
}

typedef struct {
    uint64_t handle;
    const bj_class *type;
    bool busy;
    bool finalized;
} bj_instance;

// Each class in each mapped addon has a distinct address, including across rebuilds.
static napi_type_tag bj_tag(napi_env env, const bj_class *type) {
    return (napi_type_tag){
        .lower = (uint64_t)(uintptr_t)type,
        .upper = type->external ? (uint64_t)(uintptr_t)env : 0x426c6f6f644a7301ULL
    };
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
    // A queued method still owns the native state when the last JS reference disappears.
    if (instance->busy) {
        instance->finalized = true;
        return;
    }
    bj_retire(instance);
    free(instance);
}

static inline void bj_finish_instance(bj_instance *instance) {
    instance->busy = false;
    if (instance->finalized) bj_finalize(NULL, instance, NULL);
}

static bool bj_new_target(napi_env env, napi_callback_info info, napi_value *receiver, const bj_class *type, bool *empty) {
    napi_value target;
    if (!bj_ok(env, napi_get_new_target(env, info, &target))) return false;
    if (type->external) {
        *receiver = NULL;
        if (!target) return true;
        napi_throw_type_error(env, "ERR_BLOOD_CONSTRUCTOR", "Call the external factory without new.");
        return false;
    }
    if (!target) {
        napi_throw_type_error(env, "ERR_BLOOD_CONSTRUCTOR", "Use new to construct a Blood class.");
        return false;
    }
    if (!type->factories)
        return bj_ok(env, napi_get_cb_info(env, info, NULL, NULL, receiver, NULL));
    void *data;
    size_t argc = 1;
    napi_value arg, marker;
    if (!bj_ok(env, napi_get_cb_info(env, info, &argc, &arg, receiver, &data))) return false;
    const bj_binding *binding = data;
    return argc != 1 || (bj_ok(env, napi_get_reference_value(env, binding->marker, &marker)) &&
                         bj_ok(env, napi_strict_equals(env, arg, marker, empty)));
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
    napi_type_tag tag = bj_tag(env, type);
    if (type->external) {
        if (!bj_ok(env, napi_create_external(env, instance, bj_finalize, NULL, &receiver))) {
            bj_finalize(env, instance, NULL);
            return NULL;
        }
        if (!bj_ok(env, napi_type_tag_object(env, receiver, &tag))) {
            // Node owns the finalizer once the external exists.
            bj_retire(instance);
            return NULL;
        }
        return receiver;
    }
    if (!bj_ok(env, napi_type_tag_object(env, receiver, &tag)) ||
        !bj_ok(env, napi_wrap(env, receiver, instance, bj_finalize, NULL, NULL))) {
        bj_finalize(env, instance, NULL);
        return NULL;
    }
    return receiver;
}

static inline bool bj_hold_factory(napi_env env, napi_callback_info info, napi_ref *ref) {
    napi_value receiver;
    return bj_factory_receiver(env, info, &receiver) &&
           bj_ok(env, napi_create_reference(env, receiver, 1, ref));
}

static inline napi_value bj_attach_result(napi_env env, napi_ref ref, uint64_t *owner, const bj_class *type) {
    napi_value receiver = NULL;
    if (!type->external && !bj_ok(env, napi_get_reference_value(env, ref, &receiver))) return NULL;
    uint64_t handle = *owner;
    *owner = 0;
    return bj_attach(env, receiver, handle, type);
}

static bj_instance *bj_receiver(napi_env env, napi_callback_info info, bool closing) {
    napi_value receiver, first;
    size_t count = 1;
    void *data;
    if (!bj_ok(env, napi_get_cb_info(env, info, &count, &first, &receiver, &data))) return NULL;
    const bj_class *type = ((const bj_binding *)data)->type;
    if (closing && !bj_args(env, info, type->external ? 1 : 0, &first)) return NULL;
    if (type->external) {
        if (!count) {
            napi_throw_type_error(env, "ERR_INVALID_ARG_COUNT", "Pass an external handle as the first argument.");
            return NULL;
        }
        receiver = first;
    }
    napi_type_tag tag = bj_tag(env, type);
    bool valid = false;
    napi_valuetype kind;
    if (type->external && !bj_ok(env, napi_typeof(env, receiver, &kind))) return NULL;
    if ((!type->external || kind == napi_external) &&
        !bj_ok(env, napi_check_object_type_tag(env, receiver, &tag, &valid))) return NULL;
    if (!valid) {
        napi_throw_type_error(env, "ERR_BLOOD_RECEIVER", type->external
            ? "Pass an external handle from this factory."
            : "Call the method on its original Blood class.");
        return NULL;
    }
    void *wrapped;
    if (!bj_ok(env, type->external ? napi_get_value_external(env, receiver, &wrapped)
                                  : napi_unwrap(env, receiver, &wrapped))) return NULL;
    bj_instance *instance = wrapped;
    if (!closing && !instance->handle) {
        napi_throw_error(env, "ERR_BLOOD_DISPOSED", "This instance is disposed. Create a new instance.");
        return NULL;
    }
    if (instance->busy) {
        napi_throw_error(env, "ERR_BLOOD_BUSY", "Finish the current method before using this instance.");
        return NULL;
    }
    return instance;
}

static inline bool bj_reserve_instance(napi_env env, napi_callback_info info, bj_instance **out) {
    bj_instance *instance = bj_receiver(env, info, false);
    if (!instance) return false;
    instance->busy = true;
    *out = instance;
    return true;
}

static napi_value bj_close(napi_env env, napi_callback_info info) {
    bj_instance *instance = bj_receiver(env, info, true);
    if (!instance) return NULL;
    if (!bj_retire(instance)) {
        napi_throw_error(env, "ERR_BLOOD_DISPOSE", "Blood could not release the instance.");
        return NULL;
    }
    return bj_make_void(env);
}

// Delegating with yield* passes an argument to next(), so accept one and ignore it.
static inline bool bj_step_args(napi_env env, napi_callback_info info, napi_value *argv) {
    size_t count = 1;
    return bj_ok(env, napi_get_cb_info(env, info, &count, argv, NULL, NULL));
}

// A null from the optional result ends the iteration.
static inline napi_value bj_step_result(napi_env env, napi_value value) {
    napi_valuetype type;
    napi_value done;
    if (!value || !bj_ok(env, napi_typeof(env, value, &type)) ||
        !bj_ok(env, napi_get_boolean(env, type == napi_null, &done))) return NULL;
    if (type == napi_null) value = bj_make_void(env);
    return bj_group_result(env, false, 2, (const char *[]){"value", "done"}, (napi_value[]){value, done});
}

static napi_value bj_self(napi_env env, napi_callback_info info) {
    napi_value receiver;
    return bj_ok(env, napi_get_cb_info(env, info, NULL, NULL, &receiver, NULL)) ? receiver : NULL;
}

// An instance is its own iterator, like a JavaScript generator.
static bool bj_define_iterator(napi_env env, napi_value cls, const char *name) {
    napi_value symbol, object, iterator, inherit, chain[2];
    napi_property_descriptor self = { .method = bj_self, .attributes = napi_default_method };
    if (!bj_ok(env, napi_get_named_property(env, cls, "prototype", &chain[0])) ||
        !bj_builtin(env, "Symbol", &symbol) ||
        !bj_ok(env, napi_get_named_property(env, symbol, name, &self.name)) ||
        !bj_ok(env, napi_define_properties(env, chain[0], 1, &self))) return false;
    if (strcmp(name, "iterator") != 0) return true;
    // Inherit helpers such as map and take.
    return bj_builtin(env, "Object", &object) && bj_builtin(env, "Iterator", &iterator) &&
           bj_ok(env, napi_get_named_property(env, object, "setPrototypeOf", &inherit)) &&
           bj_ok(env, napi_get_named_property(env, iterator, "prototype", &chain[1])) &&
           bj_ok(env, napi_call_function(env, object, inherit, 2, chain, NULL));
}

static bool bj_define_class(napi_env env, napi_value exports, const char *name, const bj_binding *binding,
                            napi_callback constructor, napi_property_descriptor *members, size_t count) {
    napi_value global, symbol, dispose, cls;
    const bj_class *type = binding->type;
    bj_binding *factory = NULL;
    if (type->factories) {
        factory = calloc(1, sizeof(*factory));
        if (!factory) { bj_oom(env); return false; }
        factory->type = type;
        factory->env = env;
        napi_value marker;
        if (!bj_ok(env, napi_create_object(env, &marker)) ||
            !bj_ok(env, napi_create_reference(env, marker, 1, &factory->marker)) ||
            !bj_ok(env, napi_add_env_cleanup_hook(env, bj_free_binding, factory))) {
            bj_free_binding(factory);
            return false;
        }
        binding = factory;
    }
    for (size_t i = 0; i < count; i++) members[i].data = (void *)binding;
    if (type->external) {
        return bj_ok(env, napi_create_function(env, name, NAPI_AUTO_LENGTH, constructor, (void *)binding, &cls)) &&
               bj_ok(env, napi_define_properties(env, cls, count, members)) &&
               bj_ok(env, napi_set_named_property(env, exports, name, cls));
    }
    if (!bj_ok(env, napi_get_global(env, &global)) ||
        !bj_ok(env, napi_get_named_property(env, global, "Symbol", &symbol)) ||
        !bj_ok(env, napi_get_named_property(env, symbol, "dispose", &dispose))) return false;
    members[count - 1].name = dispose;
    return bj_ok(env, napi_define_class(env, name, NAPI_AUTO_LENGTH, constructor, (void *)binding, count, members, &cls)) &&
           (!factory || bj_ok(env, napi_create_reference(env, cls, 1, &factory->constructor))) &&
           (!type->iterator || bj_define_iterator(env, cls, type->iterator)) &&
           bj_ok(env, napi_set_named_property(env, exports, name, cls));
}

#endif
