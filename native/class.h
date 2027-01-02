#ifndef BLOOD_JS_CLASS_H
#define BLOOD_JS_CLASS_H

#include "runtime.h"

typedef struct {
    // Creates a store for the state of every instance.
    uint64_t (*open)(void);
    // Ends one state, or the whole store if the handle is zero.
    bool (*drop)(uint64_t store, uint64_t handle);
    // Ends an instance and reports a failure, in a class with a function for it.
    napi_callback dispose;
    bool external;
    bool factories;
    uint32_t index;
    const char *iterator;
} bj_class;

// This private data belongs to one environment, never to the shared native image.
typedef struct {
    // An array of the constructors. It also tells one of them to create an empty instance.
    napi_ref constructors;
    const bj_class *const *types;
    size_t count;
    uint64_t stores[];
} bj_classes;

static void bj_free_classes(napi_env env, void *data, void *hint) {
    bj_classes *all = data;
    (void)hint;
    for (size_t i = 0; i < all->count; i++)
        if (all->stores[i]) all->types[i]->drop(all->stores[i], 0);
    if (all->constructors) napi_delete_reference(env, all->constructors);
    free(all);
}

static bool bj_open_classes(napi_env env, const bj_class *const *types, size_t count) {
    napi_value table;
    bj_classes *all = calloc(1, sizeof(*all) + count * sizeof(*all->stores));
    if (!all) return bj_oom(env);
    all->types = types;
    all->count = count;
    bool ok = bj_ok(env, napi_create_array(env, &table)) &&
              bj_ok(env, napi_create_reference(env, table, 1, &all->constructors));
    for (size_t i = 0; ok && i < count; i++) {
        all->stores[i] = types[i]->open();
        if (!all->stores[i]) ok = bj_oom(env);
    }
    if (ok && bj_ok(env, napi_set_instance_data(env, all, bj_free_classes, NULL))) return true;
    bj_free_classes(env, all, NULL);
    return false;
}

static inline bool bj_constructors(napi_env env, napi_value *table) {
    void *data;
    return bj_ok(env, napi_get_instance_data(env, &data)) &&
           bj_ok(env, napi_get_reference_value(env, ((bj_classes *)data)->constructors, table));
}

static inline bool bj_store(napi_env env, const bj_class *type, uint64_t *out) {
    void *data;
    if (!bj_ok(env, napi_get_instance_data(env, &data))) return false;
    *out = ((bj_classes *)data)->stores[type->index];
    return true;
}

typedef struct {
    uint64_t store;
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
    if (!instance->type->drop(instance->store, instance->handle)) return false;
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

// What a call does with an instance. After a move, the state belongs to the function.
typedef enum { BJ_READ, BJ_CHANGE, BJ_MOVE } bj_use;

// An instance that a call uses. Each call lists an instance once, and an empty entry ends the list.
typedef struct {
    bj_instance *instance;
    bj_use use;
    bool retired;
} bj_hold;

static bool bj_idle(napi_env env, const bj_instance *instance) {
    if (!instance->busy) return true;
    napi_throw_error(env, "ERR_BLOOD_BUSY", "Finish the current call before using this instance.");
    return false;
}

static bool bj_hold_instance(napi_env env, bj_instance *instance, bj_use use, bj_hold *held) {
    if (!instance->handle) {
        napi_throw_error(env, "ERR_BLOOD_DISPOSED", "This instance is disposed. Create a new instance.");
        return false;
    }
    if (!bj_idle(env, instance)) return false;
    while (held->instance) held++;
    *held = (bj_hold){ .instance = instance, .use = use };
    instance->busy = true;
    return true;
}

// A trap loses the state of each instance, because Blood had moved it into the call. Any other call
// only retires those that it has moved.
static inline void bj_retire_held(bj_hold *held, bj_use least) {
    for (; held && held->instance; held++)
        if (held->use >= least)
            held->retired = held->instance->type->drop(held->instance->store, held->instance->handle);
}

// The function did not run, so JavaScript keeps its instances.
static inline void bj_keep_held(bj_hold *held) {
    for (; held->instance; held++) held->use = BJ_READ;
}

static inline void bj_finish(bj_hold *held) {
    for (; held && held->instance; held++) {
        bj_instance *instance = held->instance;
        if (held->retired) instance->handle = 0;
        instance->busy = false;
        if (instance->finalized) bj_finalize(NULL, instance, NULL);
    }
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
    size_t argc = 1;
    napi_value arg, table;
    if (!bj_ok(env, napi_get_cb_info(env, info, &argc, &arg, receiver, NULL))) return false;
    return !type->factories || argc != 1 ||
           (bj_constructors(env, &table) && bj_ok(env, napi_strict_equals(env, arg, table, empty)));
}

// Stands for the constructor of a class that only Blood creates.
static inline napi_value bj_no_constructor(napi_env env, napi_callback_info info) {
    napi_value target, receiver;
    void *data;
    bool empty = false;
    if (!bj_ok(env, napi_get_new_target(env, info, &target)) ||
        !bj_ok(env, napi_get_cb_info(env, info, NULL, NULL, NULL, &data))) return NULL;
    const bj_class *type = data;
    if (target && !type->external && !bj_new_target(env, info, &receiver, type, &empty)) return NULL;
    if (empty) return receiver;
    napi_throw_type_error(env, "ERR_BLOOD_CONSTRUCTOR",
                          "Only Blood creates this value. Call an exported function that returns it.");
    return NULL;
}

// The call owns the handle until an instance takes it.
static napi_value bj_attach(napi_env env, napi_value receiver, uint64_t *handle, const bj_class *type) {
    uint64_t store;
    if (!bj_store(env, type, &store)) return NULL;
    bj_instance *instance = calloc(1, sizeof(*instance));
    if (!instance) {
        bj_oom(env);
        return NULL;
    }
    instance->store = store;
    instance->handle = *handle;
    instance->type = type;
    *handle = 0;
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

static inline napi_value bj_make_instance(napi_env env, uint64_t *handle, const bj_class *type) {
    napi_value table, ctor, receiver = NULL;
    if (!type->external && (!bj_constructors(env, &table) ||
                            !bj_ok(env, napi_get_element(env, table, type->index, &ctor)) ||
                            !bj_ok(env, napi_new_instance(env, ctor, 1, &table, &receiver)))) return NULL;
    return bj_attach(env, receiver, handle, type);
}

// The instances inside a collection arrive in a table of their own, in the same order.
// Each entry has the index of a class, its store and a handle.
typedef struct {
    bj_slot slot;
    size_t next;
} bj_instances;

static inline size_t bj_instance_count(const bj_instances *table) {
    return table->slot.bytes.len / 3;
}

static inline napi_value bj_next_instance(napi_env env, bj_instances *table, const bj_class *const *types) {
    uint64_t *entry = (uint64_t *)table->slot.bytes.data + 3 * table->next++;
    return bj_make_instance(env, &entry[2], types[entry[0]]);
}

// Drop the state that no instance took.
static inline void bj_clear_instances(bj_instances *table, const bj_class *const *types) {
    const uint64_t *entry = table->slot.bytes.data;
    for (size_t i = 0; i < bj_instance_count(table); i++, entry += 3)
        if (entry[2]) types[entry[0]]->drop(entry[1], entry[2]);
    free(table->slot.bytes.data);
}

// A value that is not an instance of this class leaves *out empty.
// Only the receiver of a method is known to be an object before this check.
static bool bj_unwrap(napi_env env, napi_value value, bool object, const bj_class *type, bj_instance **out) {
    napi_type_tag tag = bj_tag(env, type);
    napi_valuetype kind;
    void *wrapped = NULL;
    if (!object) {
        if (!bj_ok(env, napi_typeof(env, value, &kind))) return false;
        object = kind == (type->external ? napi_external : napi_object);
    }
    if (object && !bj_ok(env, napi_check_object_type_tag(env, value, &tag, &object))) return false;
    if (object && !bj_ok(env, type->external ? napi_get_value_external(env, value, &wrapped)
                                             : napi_unwrap(env, value, &wrapped))) return false;
    *out = wrapped;
    return true;
}

static bj_instance *bj_receiver(napi_env env, napi_callback_info info, bool closing) {
    napi_value receiver, first;
    size_t count = 1;
    void *data;
    if (!bj_ok(env, napi_get_cb_info(env, info, &count, &first, &receiver, &data))) return NULL;
    const bj_class *type = data;
    if (closing && !bj_args(env, info, type->external ? 1 : 0, &first)) return NULL;
    if (type->external) {
        if (!count) {
            napi_throw_type_error(env, "ERR_INVALID_ARG_COUNT", "Pass an external handle as the first argument.");
            return NULL;
        }
        receiver = first;
    }
    bj_instance *instance;
    if (!bj_unwrap(env, receiver, !type->external, type, &instance)) return NULL;
    if (!instance)
        napi_throw_type_error(env, "ERR_BLOOD_RECEIVER", type->external
            ? "Pass an external handle from this factory."
            : "Call the method on its original Blood class.");
    return instance;
}

static inline bool bj_hold_receiver(napi_env env, napi_callback_info info, bj_use use, bj_hold *held) {
    bj_instance *instance = bj_receiver(env, info, false);
    return instance && bj_hold_instance(env, instance, use, held);
}

// Parameters that only read a class can name the same instance.
static inline bool bj_read_instance(napi_env env, napi_value value, const char *name, const char *expected,
                                    const bj_class *type, bj_use use, bj_hold *held, uint64_t *out) {
    bj_instance *instance;
    if (!bj_unwrap(env, value, false, type, &instance)) return false;
    if (!instance) return bj_invalid(env, name, expected, false);
    const bj_hold *known = held;
    while (known->instance && known->instance != instance) known++;
    if (known->instance && (use != BJ_READ || known->use != BJ_READ))
        return bj_invalid(env, name, "a separate instance", false);
    if (!known->instance && !bj_hold_instance(env, instance, use, held)) return false;
    *out = instance->handle;
    return true;
}

static napi_value bj_close(napi_env env, napi_callback_info info) {
    bj_instance *instance = bj_receiver(env, info, true);
    if (!instance || !bj_idle(env, instance)) return NULL;
    if (instance->handle && instance->type->dispose) return instance->type->dispose(env, info);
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

static bool bj_define_class(napi_env env, napi_value exports, const char *name, const bj_class *type,
                            napi_callback constructor, napi_property_descriptor *members, size_t count) {
    napi_value symbol, dispose, cls, table;
    void *data = (void *)type;
    for (size_t i = 0; i < count; i++) members[i].data = data;
    if (type->external) {
        return bj_ok(env, napi_create_function(env, name, NAPI_AUTO_LENGTH, constructor, data, &cls)) &&
               bj_ok(env, napi_define_properties(env, cls, count, members)) &&
               bj_ok(env, napi_set_named_property(env, exports, name, cls));
    }
    if (!bj_builtin(env, "Symbol", &symbol) ||
        !bj_ok(env, napi_get_named_property(env, symbol, "dispose", &dispose))) return false;
    members[count - 1].name = dispose;
    return bj_ok(env, napi_define_class(env, name, NAPI_AUTO_LENGTH, constructor, data, count, members, &cls)) &&
           (!type->factories || (bj_constructors(env, &table) &&
                                 bj_ok(env, napi_set_element(env, table, type->index, cls)))) &&
           (!type->iterator || bj_define_iterator(env, cls, type->iterator)) &&
           bj_ok(env, napi_set_named_property(env, exports, name, cls));
}

#endif
