#ifndef BLOOD_JS_RUNTIME_H
#define BLOOD_JS_RUNTIME_H

#include <float.h>
#include <math.h>
#include <sched.h>
#include <stdbool.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <node_api.h>
#include "utf8.h"

typedef struct {
    void *data;
    size_t len;
    bool failed;
} bj_bytes;

static inline bool bj_ok(napi_env env, napi_status status) {
    if (status == napi_ok) return true;

    bool pending;
    if (napi_is_exception_pending(env, &pending) == napi_ok && !pending) {
        napi_throw_error(env, "ERR_BLOOD_NAPI", "Node-API could not complete the native call.");
    }
    return false;
}

// Blood keeps the trap of the last call on each thread. Its header can arrive after this one.
int32_t blood_last_trap_code(void);
const char *blood_last_trap_msg(void);

static inline bool bj_trapped(napi_env env) {
    if (blood_last_trap_code() == 0) return false;
    napi_throw_error(env, "ERR_BLOOD_TRAP", blood_last_trap_msg());
    return true;
}

static inline bool bj_builtin(napi_env env, const char *name, napi_value *ctor) {
    napi_value global;
    return bj_ok(env, napi_get_global(env, &global)) &&
           bj_ok(env, napi_get_named_property(env, global, name, ctor));
}

// Slots are scoped to a single invocation. No JS handles leave the JS thread.
typedef struct {
    napi_ref table;
} bj_values;

static inline bool bj_retain(napi_env env, bj_values *values, napi_value value, uint64_t *out) {
    static _Atomic uint64_t next = 1;
    napi_value table;
    if (!values->table) {
        if (!bj_ok(env, napi_create_object(env, &table)) ||
            !bj_ok(env, napi_create_reference(env, table, 1, &values->table))) return false;
    } else if (!bj_ok(env, napi_get_reference_value(env, values->table, &table))) return false;

    *out = atomic_fetch_add_explicit(&next, 1, memory_order_relaxed);
    char key[24];
    snprintf(key, sizeof(key), "v%llu", (unsigned long long)*out);
    napi_property_descriptor prop = { .utf8name = key, .value = value };
    return bj_ok(env, napi_define_properties(env, table, 1, &prop));
}

static inline napi_value bj_lookup(napi_env env, bj_values *values, uint64_t slot) {
    if (values->table) {
        napi_value table, key, value;
        bool own;
        char name[24];
        snprintf(name, sizeof(name), "v%llu", (unsigned long long)slot);
        if (!bj_ok(env, napi_get_reference_value(env, values->table, &table)) ||
            !bj_ok(env, napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &key)) ||
            !bj_ok(env, napi_has_own_property(env, table, key, &own))) return NULL;
        if (own) return bj_ok(env, napi_get_property(env, table, key, &value)) ? value : NULL;
    }
    napi_throw_error(env, "ERR_BLOOD_VALUE", "Invalid JSValue. Use a value from the current invocation.");
    return NULL;
}

static inline void bj_clear_values(napi_env env, bj_values *values) {
    if (env && values->table) bj_ok(env, napi_delete_reference(env, values->table));
}

// Node stores undefined for each argument that the caller leaves out.
static inline bool bj_args_between(napi_env env, napi_callback_info info, size_t min, size_t max, napi_value *argv) {
    size_t actual = max;
    if (!bj_ok(env, napi_get_cb_info(env, info, &actual, argv, NULL, NULL))) return false;
    if (actual >= min && actual <= max) return true;

    char message[128], range[32] = "";
    if (min != max) snprintf(range, sizeof(range), "%zu to ", min);
    snprintf(message, sizeof(message), "Expected %s%zu argument%s, received %zu.",
             range, max, max == 1 ? "" : "s", actual);
    napi_throw_type_error(env, "ERR_INVALID_ARG_COUNT", message);
    return false;
}

static inline bool bj_args(napi_env env, napi_callback_info info, size_t expected, napi_value *argv) {
    return bj_args_between(env, info, expected, expected, argv);
}

// Functions that call themselves leave their large buffers to others, which return before that.
#define BJ_OUTLINE __attribute__((noinline, unused))

static BJ_OUTLINE bool bj_invalid(napi_env env, const char *name, const char *expected, bool range) {
    char message[512];
    snprintf(message, sizeof(message), "Pass %s for argument `%.320s`.", expected, name);
    if (range) napi_throw_range_error(env, "ERR_OUT_OF_RANGE", message);
    else napi_throw_type_error(env, "ERR_INVALID_ARG_TYPE", message);
    return false;
}

// An array such as `[f64; 3]` has the same length in every call.
static BJ_OUTLINE bool bj_sized(napi_env env, size_t len, uint32_t size, const char *name, const char *kind) {
    if (len == size) return true;
    char expected[64];
    snprintf(expected, sizeof(expected), "%s with %u element%s", kind, size, size == 1 ? "" : "s");
    return bj_invalid(env, name, expected, true);
}

static inline bool bj_present(napi_env env, napi_value value, bool *present) {
    napi_valuetype type;
    if (!bj_ok(env, napi_typeof(env, value, &type))) return false;
    *present = type != napi_null;
    return true;
}

static inline bool bj_given(napi_env env, napi_value value, bool *given) {
    napi_valuetype type;
    if (!bj_ok(env, napi_typeof(env, value, &type))) return false;
    *given = type != napi_undefined;
    return true;
}

static inline bool bj_read_date(napi_env env, napi_value value, const char *name, int64_t *out) {
    bool date;
    double ms;
    if (!bj_ok(env, napi_is_date(env, value, &date))) return false;
    if (!date) return bj_invalid(env, name, "a Date", false);
    if (!bj_ok(env, napi_get_date_value(env, value, &ms))) return false;
    if (!isfinite(ms)) return bj_invalid(env, name, "a valid Date", true);
    *out = (int64_t)ms;
    return true;
}

// Blood counts the nanoseconds of its own timestamps in 64 bits.
static inline bool bj_read_timestamp(napi_env env, napi_value value, const char *name, int64_t *out) {
    if (!bj_read_date(env, value, name, out)) return false;
    return llabs(*out) <= INT64_MAX / 1000000 || bj_invalid(env, name, "a Date from 1677 to 2262", true);
}

static inline napi_value bj_make_date(napi_env env, int64_t ms) {
    if (ms < -INT64_C(8640000000000000) || ms > INT64_C(8640000000000000)) {
        napi_throw_error(env, "ERR_BLOOD_RESULT", "Blood returned a timestamp outside the Date range.");
        return NULL;
    }
    napi_value date;
    return bj_ok(env, napi_create_date(env, (double)ms, &date)) ? date : NULL;
}

static inline bool bj_read_bool(napi_env env, napi_value value, const char *name, bool *out) {
    napi_status status = napi_get_value_bool(env, value, out);
    if (status == napi_boolean_expected) return bj_invalid(env, name, "a boolean", false);
    return bj_ok(env, status);
}

static inline bool bj_read_f64(napi_env env, napi_value value, const char *name, double *out) {
    napi_status status = napi_get_value_double(env, value, out);
    if (status == napi_number_expected) return bj_invalid(env, name, "a number", false);
    if (!bj_ok(env, status)) return false;
    return isfinite(*out) || bj_invalid(env, name, "a finite number", true);
}

static inline bool bj_read_f32(napi_env env, napi_value value, const char *name, float *out) {
    double x;
    if (!bj_read_f64(env, value, name, &x)) return false;
    if (fabs(x) > FLT_MAX) return bj_invalid(env, name, "a number in the f32 range", true);
    *out = (float)x;
    return true;
}

#define BJ_NARROW(tag, type, lo, hi)                                             \
    static inline bool bj_read_##tag(napi_env env, napi_value value,             \
                                      const char *name, type *out) {              \
        double x;                                                                \
        if (!bj_read_f64(env, value, name, &x)) return false;                     \
        if (x < (lo) || x > (hi) || x != (type)x)                               \
            return bj_invalid(env, name, "an integer in the " #tag " range", true); \
        *out = (type)x;                                                          \
        return true;                                                             \
    }
BJ_NARROW(i8, int8_t, INT8_MIN, INT8_MAX)
BJ_NARROW(u8, uint8_t, 0, UINT8_MAX)
BJ_NARROW(i16, int16_t, INT16_MIN, INT16_MAX)
BJ_NARROW(u16, uint16_t, 0, UINT16_MAX)
#undef BJ_NARROW

// Node's integer getters silently truncate fractions and wrap out-of-range values.
static inline bool bj_read_i32(napi_env env, napi_value value, const char *name, int32_t *out) {
    double x;
    if (!bj_read_f64(env, value, name, &x)) return false;
    if (x < INT32_MIN || x > INT32_MAX || x != (int32_t)x) {
        return bj_invalid(env, name, "an integer between -2147483648 and 2147483647", true);
    }
    *out = (int32_t)x;
    return true;
}

static inline bool bj_read_u32(napi_env env, napi_value value, const char *name, uint32_t *out) {
    double x;
    if (!bj_read_f64(env, value, name, &x)) return false;
    if (x < 0 || x > UINT32_MAX || x != (uint32_t)x) {
        return bj_invalid(env, name, "an integer between 0 and 4294967295", true);
    }
    *out = (uint32_t)x;
    return true;
}

static inline bool bj_read_i64(napi_env env, napi_value value, const char *name, int64_t *out) {
    bool lossless;
    napi_status status = napi_get_value_bigint_int64(env, value, out, &lossless);
    if (status == napi_bigint_expected) return bj_invalid(env, name, "a bigint", false);
    if (!bj_ok(env, status)) return false;
    return lossless || bj_invalid(env, name, "a signed 64-bit bigint", true);
}

static inline bool bj_read_u64(napi_env env, napi_value value, const char *name, uint64_t *out) {
    bool lossless;
    napi_status status = napi_get_value_bigint_uint64(env, value, out, &lossless);
    if (status == napi_bigint_expected) return bj_invalid(env, name, "a bigint", false);
    if (!bj_ok(env, status)) return false;
    return lossless || bj_invalid(env, name, "an unsigned 64-bit bigint", true);
}

// Read a value and ask Blood whether it satisfies the rule of its type.
#define BJ_RULE(tag, type, base, expected)                                              \
    static BJ_OUTLINE bool bj_checked_##tag(napi_env env, napi_value value,              \
                                            const char *name, void *out) {              \
        type n;                                                                         \
        if (!bj_read_##base(env, value, name, &n)) return false;                         \
        bool valid = bj_rule_##tag(n);                                                  \
        if (bj_trapped(env)) return false;                                              \
        memcpy(out, &n, sizeof(n));                                                     \
        return valid || bj_invalid(env, name, expected, true);                          \
    }

static inline bool bj_oom(napi_env env) {
    napi_throw_error(env, "ERR_BLOOD_MEMORY", "The native call ran out of memory.");
    return false;
}

static inline bool bj_read_str(napi_env env, napi_value value, const char *name, bj_bytes *out) {
    size_t len;
    napi_status status = napi_get_value_string_utf8(env, value, NULL, 0, &len);
    if (status == napi_string_expected) return bj_invalid(env, name, "a string", false);
    if (!bj_ok(env, status)) return false;
    if (len == SIZE_MAX) return bj_oom(env);

    char *data = malloc(len + 1);
    if (!data) return bj_oom(env);
    if (!bj_ok(env, napi_get_value_string_utf8(env, value, data, len + 1, &len))) {
        free(data);
        return false;
    }
    *out = (bj_bytes){ .data = (uint8_t *)data, .len = len };
    return true;
}

enum { BJ_LOCAL_STR_CAPACITY = 128 };

static inline bool bj_read_local_str(napi_env env, napi_value value, const char *name,
                                     bj_bytes *out, char buffer[static BJ_LOCAL_STR_CAPACITY]) {
    size_t len;
    napi_status status = napi_get_value_string_utf8(env, value, buffer, BJ_LOCAL_STR_CAPACITY, &len);
    if (status == napi_string_expected) return bj_invalid(env, name, "a string", false);
    if (!bj_ok(env, status)) return false;

    // Node can stop before a four-byte character. Leave room for it and the terminator.
    if (len >= BJ_LOCAL_STR_CAPACITY - 4) return bj_read_str(env, value, name, out);
    *out = (bj_bytes){ .data = buffer, .len = len };
    return true;
}

// The caller must keep the view rooted and must not re-enter JavaScript while using it.
static inline bool bj_borrow_array(napi_env env, napi_value value, const char *name, bj_bytes *out,
                                 napi_typedarray_type expected, size_t width, const char *description) {
    napi_typedarray_type kind = (napi_typedarray_type)-1;
    size_t len;
    void *data;
    napi_value buffer;
    napi_status status = napi_get_typedarray_info(env, value, &kind, &len, &data, &buffer, NULL);
    if (status == napi_invalid_arg) return bj_invalid(env, name, description, false);
    if (!bj_ok(env, status)) return false;
    if (kind != expected) return bj_invalid(env, name, description, false);

    bool ordinary;
    if (!bj_ok(env, napi_is_arraybuffer(env, buffer, &ordinary))) return false;
    if (!ordinary) return bj_invalid(env, name, "an unshared typed array", false);
    // Detachment resets length to zero. An attached empty view may also have a null address.
    if (!len) {
        bool detached;
        if (!bj_ok(env, napi_is_detached_arraybuffer(env, buffer, &detached))) return false;
        if (detached) return bj_invalid(env, name, "an attached typed array", false);
    } else if (!data) {
        return bj_invalid(env, name, "an attached typed array", false);
    }

    if (len > SIZE_MAX / width) return bj_oom(env);
    *out = (bj_bytes){ .data = data, .len = len };
    return true;
}

// Compare distances so neither endpoint requires pointer arithmetic across allocations.
static inline bool bj_disjoint(napi_env env, bj_bytes a, size_t aw, bj_bytes b, size_t bw,
                               const char *name) {
    if (!a.len || !b.len) return true;
    uintptr_t x = (uintptr_t)a.data, y = (uintptr_t)b.data;
    if (x <= y ? y - x >= a.len * aw : x - y >= b.len * bw) return true;
    return bj_invalid(env, name, "a view that does not overlap a mutable borrow", false);
}

static inline bool bj_copy_array(napi_env env, bj_bytes view, size_t width, bj_bytes *out) {
    void *copy = malloc(view.len ? view.len * width : 1);
    if (!copy) return bj_oom(env);
    if (view.len) memcpy(copy, view.data, view.len * width);
    *out = (bj_bytes){ .data = copy, .len = view.len };
    return true;
}

// The call owns the snapshot until Blood takes it or validation fails.
#define BJ_CAPTURE(tag, type)                                                                \
    static bool bj_capture_##tag(napi_env env, bj_bytes view, bj_bytes *fallback,             \
                                 uint64_t *owner) {                                           \
        if (!view.len) return true;                                                          \
        *owner = bj_snapshot_##tag(view.data, view.len);                                      \
        if (bj_trapped(env)) return false;                                                    \
        return *owner || bj_copy_array(env, view, sizeof(type), fallback);                    \
    }

static inline bool bj_read_array(napi_env env, napi_value value, const char *name, bj_bytes *out,
                                 napi_typedarray_type expected, size_t width, const char *description) {
    bj_bytes view;
    if (!bj_borrow_array(env, value, name, &view, expected, width, description)) return false;
    return bj_copy_array(env, view, width, out);
}

static inline bool bj_borrow_buffer(napi_env env, napi_value value, const char *name, bj_bytes *out,
                                    bool dataview) {
    bool valid, detached;
    napi_value buffer = value;
    bj_bytes bytes = {0};
    if (dataview) {
        if (!bj_ok(env, napi_is_dataview(env, value, &valid))) return false;
        if (!valid) return bj_invalid(env, name, "a DataView", false);
        if (!bj_ok(env, napi_get_dataview_info(env, value, &bytes.len, &bytes.data, &buffer, NULL)))
            return false;
    }
    if (!bj_ok(env, napi_is_arraybuffer(env, buffer, &valid))) return false;
    if (!valid) return bj_invalid(env, name, dataview ? "an unshared DataView" : "an ArrayBuffer", false);
    if (!bj_ok(env, napi_is_detached_arraybuffer(env, buffer, &detached))) return false;
    if (detached) return bj_invalid(env, name, "an attached buffer", false);
    if (!dataview && !bj_ok(env, napi_get_arraybuffer_info(env, buffer, &bytes.data, &bytes.len)))
        return false;
    if (bytes.len && !bytes.data) return bj_invalid(env, name, "an attached buffer", false);
    *out = bytes;
    return true;
}

static inline napi_value bj_make_buffer(napi_env env, bj_bytes x, bool dataview);
static inline napi_value bj_make_array(napi_env env, bj_bytes x, napi_typedarray_type kind, size_t width);

typedef struct {
    bool missing;
    enum { BJ_OUTPUT_STAGED, BJ_OUTPUT_ARRAY, BJ_OUTPUT_BUFFER, BJ_OUTPUT_VIEW } destination;
    union {
        struct {
            napi_env env;
            napi_typedarray_type kind;
            napi_value result;
        } js;
        bj_bytes bytes;
        int8_t i8;
        uint8_t u8;
        int16_t i16;
        uint16_t u16;
        int32_t i32;
        uint32_t u32;
        int64_t i64;
        uint64_t u64;
        float f32;
        double f64;
        bool flag;
    };
} bj_slot;

// Another thread has a store of instances open. It moves one state and closes the store.
void bj_pause(void) {
    sched_yield();
}

void bj_none(uint64_t ctx) {
    ((bj_slot *)(uintptr_t)ctx)->missing = true;
}

// Copy while Blood owns the slice. The worker must never call Node-API.
static inline void bj_copy_with(uint64_t ctx, const void *data, size_t len, size_t width,
                                void *(*transfer)(void *, const void *, size_t)) {
    bj_slot *out = (bj_slot *)(uintptr_t)ctx;
    if (len > SIZE_MAX / width || (len && !data)) {
        if (out->destination == BJ_OUTPUT_STAGED) out->bytes.failed = true;
        else bj_oom(out->js.env);
        return;
    }
    if (out->destination != BJ_OUTPUT_STAGED) {
        bj_bytes view = { .data = (void *)data, .len = len };
        out->js.result = out->destination == BJ_OUTPUT_ARRAY
            ? bj_make_array(out->js.env, view, out->js.kind, width)
            : bj_make_buffer(out->js.env, view, out->destination == BJ_OUTPUT_VIEW);
        return;
    }
    void *copy = len ? malloc(len * width) : NULL;
    if (len && !copy) {
        out->bytes.failed = true;
        return;
    }
    if (len) transfer(copy, data, len * width);
    free(out->bytes.data);
    out->bytes = (bj_bytes){ .data = copy, .len = len };
}

static void bj_copy(uint64_t ctx, const void *data, size_t len, size_t width) {
    bj_copy_with(ctx, data, len, width, memcpy);
}

// A numeric enum has numbers. Every other enum has names.
static inline bool bj_read_enum(napi_env env, napi_value value, const char *name, uint32_t *out,
                                const char *const *names, const double *numbers, uint32_t count) {
    double number = 0;
    bj_bytes text = {0};
    if (numbers) {
        napi_status status = napi_get_value_double(env, value, &number);
        if (status == napi_number_expected) return bj_invalid(env, name, "a number", false);
        if (!bj_ok(env, status)) return false;
    } else if (!bj_read_str(env, value, name, &text)) {
        return false;
    }
    uint32_t i = 0;
    while (i < count && (numbers ? numbers[i] != number
                                 : text.len != strlen(names[i]) || memcmp(text.data, names[i], text.len) != 0)) ++i;
    free(text.data);
    *out = i;
    return i < count || bj_invalid(env, name, "a declared enum variant", true);
}

static inline bool bj_read_union(napi_env env, napi_value value, const char *name, uint32_t *out,
                                 const napi_valuetype *kinds, uint32_t count) {
    napi_valuetype type;
    if (!bj_ok(env, napi_typeof(env, value, &type))) return false;
    for (uint32_t i = 0; i < count; ++i) {
        if (kinds[i] == type) {
            *out = i;
            return true;
        }
    }
    return bj_invalid(env, name, "a declared union member", false);
}

static inline napi_value bj_bad_variant(napi_env env) {
    napi_throw_error(env, "ERR_BLOOD_RESULT", "Blood returned an unknown enum variant.");
    return NULL;
}

static inline napi_value bj_make_enum(napi_env env, uint32_t index, const char *const *names,
                                      const double *numbers, uint32_t count) {
    if (index >= count) return bj_bad_variant(env);
    napi_value result;
    napi_status status = numbers ? napi_create_double(env, numbers[index], &result)
                                 : napi_create_string_utf8(env, names[index], NAPI_AUTO_LENGTH, &result);
    return bj_ok(env, status) ? result : NULL;
}

// The public functions of a type that is no class.
static inline bool bj_export_object(napi_env env, napi_value exports, const char *name,
                                    const napi_property_descriptor *functions, size_t count) {
    napi_property_descriptor exported = { .utf8name = name, .attributes = napi_default_jsproperty };
    return bj_ok(env, napi_create_object(env, &exported.value)) &&
           bj_ok(env, napi_define_properties(env, exported.value, count, functions)) &&
           bj_ok(env, napi_define_properties(env, exports, 1, &exported));
}

static inline bool bj_export_enum(napi_env env, napi_value exports, const char *name,
                                  const char *const *keys, const char *const *names,
                                  const double *numbers, uint32_t count,
                                  const napi_property_descriptor *functions, size_t size) {
    napi_value object;
    if (!bj_ok(env, napi_create_object(env, &object))) return false;
    for (uint32_t i = 0; i < count; ++i) {
        napi_property_descriptor member = {
            .utf8name = keys[i],
            .attributes = napi_enumerable,
            .value = bj_make_enum(env, i, names, numbers, count)
        };
        if (!member.value || !bj_ok(env, napi_define_properties(env, object, 1, &member))) return false;
    }
    if (size && !bj_ok(env, napi_define_properties(env, object, size, functions))) return false;
    napi_property_descriptor exported = { .utf8name = name, .attributes = napi_enumerable, .value = object };
    return bj_ok(env, napi_object_freeze(env, object)) &&
           bj_ok(env, napi_define_properties(env, exports, 1, &exported));
}

// Call the binding once so that JavaScript reads an ordinary immutable value.
static inline bool bj_export_constant(napi_env env, napi_value exports, const char *name, napi_callback read) {
    napi_value call;
    napi_property_descriptor exported = { .utf8name = name, .attributes = napi_enumerable };
    return bj_ok(env, napi_create_function(env, name, NAPI_AUTO_LENGTH, read, NULL, &call)) &&
           bj_ok(env, napi_call_function(env, exports, call, 0, NULL, &exported.value)) &&
           bj_ok(env, napi_define_properties(env, exports, 1, &exported));
}

#define BJ_STORE(tag, type)                                                        \
    void bj_put_##tag(uint64_t ctx, type value) {                                  \
        ((bj_slot *)(uintptr_t)ctx)->tag = value;                                  \
    }                                                                               \
    void bj_write_##tag(uint64_t ctx, const type *data, size_t len) {               \
        bj_copy(ctx, data, len, sizeof(type));                                       \
    }
BJ_STORE(i8, int8_t)
BJ_STORE(u8, uint8_t)
BJ_STORE(i16, int16_t)
BJ_STORE(u16, uint16_t)
BJ_STORE(i32, int32_t)
BJ_STORE(u32, uint32_t)
BJ_STORE(i64, int64_t)
BJ_STORE(u64, uint64_t)
BJ_STORE(f32, float)
BJ_STORE(f64, double)
#undef BJ_STORE

void bj_put_bool(uint64_t ctx, bool value) {
    ((bj_slot *)(uintptr_t)ctx)->flag = value;
}

void bj_failure(uint64_t ctx, const uint8_t *message, size_t len) {
    bj_copy(ctx, message, len, 1);
    ((bj_slot *)(uintptr_t)ctx)->missing = true;
}

#define BJ_SCALAR(type, ctype, create)                                      \
    static inline napi_value bj_make_##type(napi_env env, ctype x) {        \
        napi_value result;                                                  \
        if (!bj_ok(env, create(env, x, &result))) return NULL;              \
        return result;                                                      \
    }

BJ_SCALAR(i8, int8_t, napi_create_int32)
BJ_SCALAR(u8, uint8_t, napi_create_uint32)
BJ_SCALAR(i16, int16_t, napi_create_int32)
BJ_SCALAR(u16, uint16_t, napi_create_uint32)
BJ_SCALAR(i32, int32_t, napi_create_int32)
BJ_SCALAR(u32, uint32_t, napi_create_uint32)
BJ_SCALAR(i64, int64_t, napi_create_bigint_int64)
BJ_SCALAR(u64, uint64_t, napi_create_bigint_uint64)
BJ_SCALAR(f32, float, napi_create_double)
BJ_SCALAR(f64, double, napi_create_double)
BJ_SCALAR(bool, bool, napi_get_boolean)
#undef BJ_SCALAR

static inline napi_value bj_make_null(napi_env env) {
    napi_value result;
    if (!bj_ok(env, napi_get_null(env, &result))) return NULL;
    return result;
}

static inline napi_value bj_make_void(napi_env env) {
    napi_value result;
    if (!bj_ok(env, napi_get_undefined(env, &result))) return NULL;
    return result;
}

static inline napi_value bj_make_str(napi_env env, bj_bytes x) {
    if (x.failed) {
        bj_oom(env);
        return NULL;
    }
    napi_value result;
    const char *data = x.len ? (const char *)x.data : "";

    // Limit scratch storage to 128 KiB. Keep Node's UTF-8 decoder for other
    // sizes, failed scratch allocations and malformed sequences.
    if (x.len >= 256 && x.len <= 65536) {
        if (bj_is_ascii(x.data, x.len))
            return bj_ok(env, napi_create_string_latin1(env, data, x.len, &result)) ? result : NULL;
        char16_t *units = malloc(x.len * sizeof(*units));
        if (units) {
            size_t count = bj_decode_utf8(x.data, x.len, units);
            if (count) {
                napi_status status = napi_create_string_utf16(env, units, count, &result);
                free(units);
                return bj_ok(env, status) ? result : NULL;
            }
            free(units);
        }
    }
    if (!bj_ok(env, napi_create_string_utf8(env, data, x.len, &result))) return NULL;
    return result;
}

static inline napi_value bj_make_buffer(napi_env env, bj_bytes x, bool dataview) {
    if (x.failed) {
        bj_oom(env);
        return NULL;
    }
    napi_value buffer, result;
    void *data;
    if (!bj_ok(env, napi_create_arraybuffer(env, x.len, &data, &buffer))) return NULL;
    if (x.len) memcpy(data, x.data, x.len);
    if (!dataview) return buffer;
    if (!bj_ok(env, napi_create_dataview(env, x.len, buffer, 0, &result))) return NULL;
    return result;
}

static inline napi_value bj_make_array(napi_env env, bj_bytes x, napi_typedarray_type kind, size_t width) {
    if (x.failed) {
        bj_oom(env);
        return NULL;
    }
    napi_value result;
    if (kind == napi_uint8_array) {
        if (!bj_ok(env, napi_create_buffer_copy(env, x.len, x.len ? x.data : "", NULL, &result))) return NULL;
    } else {
        bj_bytes bytes = { .data = x.data, .len = x.len * width };
        napi_value buffer = bj_make_buffer(env, bytes, false);
        if (!buffer) return NULL;
        if (!bj_ok(env, napi_create_typedarray(env, kind, x.len, buffer, 0, &result))) return NULL;
    }
    return result;
}

// Node-API 8 cannot create a SyntaxError. The classes of JavaScript can create all of them.
static inline napi_status bj_make_error(napi_env env, const char *name, napi_value code, napi_value message,
                                        napi_value *error) {
    if (!name) return napi_create_error(env, code, message, error);
    napi_value global, class;
    napi_status status = napi_get_global(env, &global);
    if (status == napi_ok) status = napi_get_named_property(env, global, name, &class);
    if (status == napi_ok) status = napi_new_instance(env, class, 1, &message, error);
    return status == napi_ok ? napi_set_named_property(env, *error, "code", code) : status;
}

static inline napi_value bj_throw_coded(napi_env env, bj_bytes x, const char *name, napi_value code,
                                        napi_value value) {
    napi_value message = bj_make_str(env, x), error;
    if (!message || !bj_ok(env, bj_make_error(env, name, code, message, &error)) ||
        (value && !bj_ok(env, napi_set_named_property(env, error, "value", value)))) return NULL;
    napi_throw(env, error);
    return NULL;
}

// The caller broke a condition of the function, so its body did not run.
static inline napi_value bj_throw_requires(napi_env env, const char *message) {
    napi_throw_range_error(env, "ERR_BLOOD_REQUIRES", message);
    return NULL;
}

static inline napi_value bj_throw_result(napi_env env, bj_bytes x) {
    napi_value code;
    if (!bj_ok(env, napi_create_string_utf8(env, "ERR_BLOOD_RESULT", NAPI_AUTO_LENGTH, &code))) return NULL;
    return bj_throw_coded(env, x, NULL, code, NULL);
}

// A system error has the properties that Node gives its own, such as `code` and `path`.
static inline napi_value bj_throw_system(napi_env env, bj_bytes x, uint32_t count, const char *const *keys,
                                         const napi_value *values) {
    napi_value message = bj_make_str(env, x), error;
    if (!message || !bj_ok(env, napi_create_error(env, NULL, message, &error))) return NULL;
    for (uint32_t i = 0; i < count; i++)
        if (!values[i] || !bj_ok(env, napi_set_named_property(env, error, keys[i], values[i]))) return NULL;
    napi_throw(env, error);
    return NULL;
}

// The name of the variant is the code, and its data is the value of the error.
static inline napi_value bj_throw_fault(napi_env env, bj_bytes x, uint32_t index, const char *const *names,
                                        uint32_t count, const bool *has_value, napi_value value,
                                        const char *const *classes) {
    napi_value code = bj_make_enum(env, index, names, NULL, count);
    if (!code || (has_value[index] && !value)) return NULL;
    return bj_throw_coded(env, x, classes ? classes[index] : NULL, code, value);
}

static inline bool bj_group(napi_env env, napi_value value, const char *name, int arity) {
    napi_valuetype type;
    bool array;
    if (!bj_ok(env, napi_typeof(env, value, &type)) || !bj_ok(env, napi_is_array(env, value, &array))) return false;
    if (arity < 0) return (type == napi_object && !array) || bj_invalid(env, name, "an object", false);
    uint32_t len;
    if (!array) return bj_invalid(env, name, "an array", false);
    if (!bj_ok(env, napi_get_array_length(env, value, &len))) return false;
    return len == (uint32_t)arity || bj_invalid(env, name, "a tuple of the declared length", false);
}

static inline bool bj_get_own(napi_env env, napi_value value, napi_value key, const char *path, napi_value *out) {
    bool own;
    if (!bj_ok(env, napi_has_own_property(env, value, key, &own))) return false;
    if (!own) return bj_invalid(env, path, "an own property", false);
    return bj_ok(env, napi_get_property(env, value, key, out));
}

static inline bool bj_get(napi_env env, napi_value value, const char *key, const char *path, napi_value *out) {
    napi_value prop;
    return bj_ok(env, napi_create_string_utf8(env, key, NAPI_AUTO_LENGTH, &prop)) &&
           bj_get_own(env, value, prop, path, out);
}

// A missing property that has a default arrives as undefined. An inherited one is not missing.
static inline bool bj_find(napi_env env, napi_value value, const char *key, const char *path, napi_value *out) {
    napi_value prop;
    bool found;
    if (!bj_ok(env, napi_create_string_utf8(env, key, NAPI_AUTO_LENGTH, &prop)) ||
        !bj_ok(env, napi_has_property(env, value, prop, &found))) return false;
    return found ? bj_get_own(env, value, prop, path, out) : bj_ok(env, napi_get_undefined(env, out));
}

static inline bool bj_no_payload(napi_env env, napi_value value, const char *path) {
    napi_value key;
    bool own;
    if (!bj_ok(env, napi_create_string_utf8(env, "value", NAPI_AUTO_LENGTH, &key)) ||
        !bj_ok(env, napi_has_own_property(env, value, key, &own))) return false;
    return !own || bj_invalid(env, path, "a variant without a value", false);
}

static inline napi_value bj_group_result(napi_env env, bool tuple, size_t count, const char *const *keys, napi_value *values) {
    napi_value result;
    if (!bj_ok(env, tuple ? napi_create_array_with_length(env, count, &result) : napi_create_object(env, &result))) return NULL;
    for (size_t i = 0; i < count; ++i) {
        if (!values[i]) return NULL;
        napi_property_descriptor field = { .utf8name = keys[i], .value = values[i], .attributes = napi_default_jsproperty };
        if (!bj_ok(env, napi_define_properties(env, result, 1, &field))) return NULL;
    }
    return result;
}

static inline napi_value bj_tagged_result(napi_env env, uint32_t index, const char *const *names,
                                          uint32_t count, const bool *has_value, napi_value value) {
    napi_value tag = bj_make_enum(env, index, names, NULL, count);
    if (!tag) return NULL;
    return bj_group_result(env, false, has_value[index] ? 2 : 1,
                           (const char *[]){"tag", "value"}, (napi_value[]){tag, value});
}

#endif
