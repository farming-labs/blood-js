#ifndef BLOOD_JS_LISTS_H
#define BLOOD_JS_LISTS_H

#include "json.h"
#include "opaque.h"
#include "text.h"

typedef struct bj_list_spec {
    enum {
        BJ_L_list, BJ_L_record, BJ_L_tuple, BJ_L_array, BJ_L_str, BJ_L_json, BJ_L_enum, BJ_L_opaque, BJ_L_map, BJ_L_set,
        BJ_L_empty, BJ_L_tagged, BJ_L_latin1, BJ_L_utf16, BJ_L_ArrayBuffer, BJ_L_DataView, BJ_L_Uint8ClampedArray,
#ifdef BLOOD_JS_REFERENCE_H
        BJ_L_reference,
#endif
        BJ_L_instance, BJ_L_date, BJ_L_bool, BJ_L_i8, BJ_L_u8, BJ_L_i16, BJ_L_u16, BJ_L_i32, BJ_L_u32,
        BJ_L_i64, BJ_L_u64, BJ_L_f32, BJ_L_f64
    } kind;
    bool optional;
    bool fallback;
    uint32_t count;
    const char *const *names;
    const double *numbers;
    const napi_valuetype *kinds;
    const struct bj_list_spec *fields;
    napi_typedarray_type view;
    size_t width;
    const char *description;
    bj_json_kind json;
    bj_opaque_kind opaque;
} bj_list_spec;

typedef struct {
    bj_bytes *bytes;
    bj_values *values;
    size_t capacity;
} bj_list_writer;

static bool bj_list_append(napi_env env, bj_list_writer *writer, const void *data, size_t len) {
    bj_bytes *out = writer->bytes;
    if (len > SIZE_MAX - out->len) return bj_oom(env);
    size_t end = out->len + len;
    if (end > writer->capacity) {
        size_t capacity = writer->capacity > SIZE_MAX / 2 ? end : writer->capacity * 2;
        if (capacity < 128) capacity = 128;
        if (capacity < end) capacity = end;
        void *next = realloc(out->data, capacity);
        if (!next) return bj_oom(env);
        out->data = next;
        writer->capacity = capacity;
    }
    if (len) memcpy((uint8_t *)out->data + out->len, data, len);
    out->len = end;
    return true;
}

static bool bj_list_length(napi_env env, bj_list_writer *writer, uint64_t count) {
    return bj_list_append(env, writer, &count, sizeof(count));
}

static bool bj_list_text(napi_env env, bj_list_writer *writer, bj_bytes text) {
    return bj_list_length(env, writer, text.len) && bj_list_append(env, writer, text.data, text.len);
}

// A Map, Set or Date has no enumerable keys, so reading one as an object would lose its contents.
static bool bj_plain_object(napi_env env, napi_value value, const char *path) {
    napi_valuetype type;
    napi_value object, prototype;
    if (!bj_ok(env, napi_typeof(env, value, &type))) return false;
    if (type != napi_object) return bj_invalid(env, path, "a plain object", false);
    // Unlike napi_get_prototype, this reports the prototype behind a Proxy.
    if (!bj_builtin(env, "Object", &object) ||
        !bj_ok(env, napi_get_named_property(env, object, "getPrototypeOf", &prototype))) return false;
    // A plain object from any realm has at most one prototype above it.
    for (int depth = 0; type == napi_object && depth < 2; ++depth) {
        if (!bj_ok(env, napi_call_function(env, object, prototype, 1, &value, &value)) ||
            !bj_ok(env, napi_typeof(env, value, &type))) return false;
    }
    return type == napi_null || bj_invalid(env, path, "a plain object", false);
}

static bool bj_set_items(napi_env env, napi_value value, const char *path, napi_value *items) {
    napi_value set, array, proto, values, from, iterator, error;
    if (!bj_builtin(env, "Set", &set) || !bj_builtin(env, "Array", &array) ||
        !bj_ok(env, napi_get_named_property(env, set, "prototype", &proto)) ||
        !bj_ok(env, napi_get_named_property(env, proto, "values", &values)) ||
        !bj_ok(env, napi_get_named_property(env, array, "from", &from))) return false;
    // The receiver check recognizes a Set from any realm and refuses lookalikes.
    napi_status status = napi_call_function(env, value, values, 0, NULL, &iterator);
    if (status == napi_pending_exception)
        return bj_ok(env, napi_get_and_clear_last_exception(env, &error)) &&
               bj_invalid(env, path, "a Set", false);
    return bj_ok(env, status) && bj_ok(env, napi_call_function(env, array, from, 1, &iterator, items));
}

static bool bj_list_write(napi_env env, napi_value value, const char *path,
                          bj_list_writer *writer, const bj_list_spec *spec);

static bool bj_list_entry(napi_env env, napi_value object, napi_value name, const char *path,
                          bj_list_writer *writer, const bj_list_spec *spec) {
    bj_bytes text = {0};
    napi_value field;
    char key[256];
    bool ok = bj_read_str(env, name, path, &text) && bj_list_text(env, writer, text);
    int shown = text.len < sizeof(key) ? (int)text.len : (int)sizeof(key);
    snprintf(key, sizeof(key), "%s.%.*s", path, shown, text.data ? (const char *)text.data : "");
    free(text.data);
    return ok && bj_get_own(env, object, name, key, &field) &&
           bj_list_write(env, field, key, writer, spec);
}

static bool bj_list_write(napi_env env, napi_value value, const char *path,
                          bj_list_writer *writer, const bj_list_spec *spec) {
    if (spec->optional) {
        bool present;
        if (!bj_present(env, value, &present) || !bj_list_append(env, writer, &present, 1)) return false;
        if (!present) return true;
    }
    switch (spec->kind) {
    // Blood only borrows the instances among its arguments, so none arrives in a collection.
    case BJ_L_instance:
        return false;
    case BJ_L_empty:
        return bj_no_payload(env, value, path);
    case BJ_L_tagged: {
        napi_value tag, payload;
        uint32_t index;
        char key[256];
        if (spec->kinds) {
            if (!bj_read_union(env, value, path, &index, spec->kinds, spec->count) ||
                !bj_list_append(env, writer, &index, sizeof(index))) return false;
            const bj_list_spec *arm = &spec->fields[index];
            return arm->kind == BJ_L_empty || bj_list_write(env, value, path, writer, arm);
        }
        snprintf(key, sizeof(key), "%s.tag", path);
        if (!bj_group(env, value, path, -1) || !bj_get(env, value, "tag", key, &tag) ||
            !bj_read_enum(env, tag, key, &index, spec->names, NULL, spec->count) ||
            !bj_list_append(env, writer, &index, sizeof(index))) return false;
        const bj_list_spec *arm = &spec->fields[index];
        if (arm->kind == BJ_L_empty) return bj_no_payload(env, value, path);
        snprintf(key, sizeof(key), "%s.value", path);
        return bj_get(env, value, "value", key, &payload) && bj_list_write(env, payload, key, writer, arm);
    }
#ifdef BLOOD_JS_REFERENCE_H
    case BJ_L_reference: {
        uint64_t slot;
        return bj_read_reference(env, value, writer->values, &slot) &&
               bj_list_append(env, writer, &slot, sizeof(slot));
    }
#endif
    case BJ_L_latin1:
    case BJ_L_utf16: {
        bj_bytes bytes = {0};
        bool ok = bj_read_units(env, value, path, &bytes, spec->kind == BJ_L_utf16);
        size_t width = spec->kind == BJ_L_utf16 ? 2 : 1;
        ok = ok && bj_list_length(env, writer, bytes.len) && bj_list_append(env, writer, bytes.data, bytes.len * width);
        free(bytes.data);
        return ok;
    }
    case BJ_L_map: {
        napi_value keys;
        uint32_t count;
        if (!bj_plain_object(env, value, path) ||
            !bj_ok(env, napi_get_all_property_names(env, value, napi_key_own_only,
                                                    napi_key_enumerable | napi_key_skip_symbols,
                                                    napi_key_numbers_to_strings, &keys)) ||
            !bj_ok(env, napi_get_array_length(env, keys, &count)) ||
            !bj_list_length(env, writer, count)) return false;
        for (uint32_t i = 0; i < count; ++i) {
            napi_handle_scope scope;
            napi_value name;
            if (!bj_ok(env, napi_open_handle_scope(env, &scope))) return false;
            bool ok = bj_ok(env, napi_get_element(env, keys, i, &name)) &&
                      bj_list_entry(env, value, name, path, writer, spec->fields);
            if (!bj_ok(env, napi_close_handle_scope(env, scope)) || !ok) return false;
        }
        return true;
    }
    case BJ_L_set:
        if (!bj_set_items(env, value, path, &value)) return false;
        // The items are now an ordinary list.
        // fall through
    case BJ_L_list:
    case BJ_L_record:
    case BJ_L_tuple: {
        bool list = spec->kind == BJ_L_list || spec->kind == BJ_L_set;
        uint32_t count = spec->count;
        if (list) {
            bool array;
            if (!bj_ok(env, napi_is_array(env, value, &array))) return false;
            if (!array) return bj_invalid(env, path, "an array", false);
            if (!bj_ok(env, napi_get_array_length(env, value, &count)) ||
                !bj_list_length(env, writer, count)) return false;
        } else if (!bj_group(env, value, path, spec->kind == BJ_L_tuple ? (int)count : -1)) return false;
        for (uint32_t i = 0; i < count; ++i) {
            char index[16], key[256];
            if (list) snprintf(index, sizeof(index), "%u", i);
            const char *name = list ? index : spec->names[i];
            snprintf(key, sizeof(key), "%s.%s", path, name);
            const bj_list_spec *child = &spec->fields[list ? 0 : i];
            napi_handle_scope scope;
            if (!bj_ok(env, napi_open_handle_scope(env, &scope))) return false;
            napi_value field;
            bool given = true;
            bool ok = (child->fallback ? bj_find : bj_get)(env, value, name, key, &field);
            if (ok && child->fallback)
                ok = bj_given(env, field, &given) && bj_list_append(env, writer, &given, 1);
            ok = ok && (!given || bj_list_write(env, field, key, writer, child));
            if (!bj_ok(env, napi_close_handle_scope(env, scope)) || !ok) return false;
        }
        return true;
    }
    case BJ_L_opaque: {
        uint64_t slot;
        return bj_read_opaque(env, value, path, &slot, writer->values, spec->opaque) &&
               bj_list_append(env, writer, &slot, sizeof(slot));
    }
    case BJ_L_enum: {
        uint32_t index;
        return bj_read_enum(env, value, path, &index, spec->names, spec->numbers, spec->count) &&
               bj_list_append(env, writer, &index, sizeof(index));
    }
    case BJ_L_ArrayBuffer:
    case BJ_L_DataView:
    case BJ_L_Uint8ClampedArray:
    case BJ_L_array: {
        // Copy the exact view before the next getter can detach its buffer.
        bj_bytes view;
        size_t width = spec->kind == BJ_L_array ? spec->width : 1;
        bool ok;
        if (spec->kind == BJ_L_array)
            ok = bj_borrow_array(env, value, path, &view, spec->view, width, spec->description);
        else if (spec->kind == BJ_L_Uint8ClampedArray)
            ok = bj_borrow_array(env, value, path, &view, napi_uint8_clamped_array, 1, "a Uint8ClampedArray");
        else ok = bj_borrow_buffer(env, value, path, &view, spec->kind == BJ_L_DataView);
        return ok && bj_list_length(env, writer, view.len) &&
               bj_list_append(env, writer, view.data, view.len * width);
    }
    case BJ_L_str:
    case BJ_L_json: {
        bj_bytes text = {0};
        bool ok = spec->kind == BJ_L_str ? bj_read_str(env, value, path, &text)
            : bj_read_json(env, value, path, &text, spec->json, spec->count);
        ok = ok && bj_list_text(env, writer, text);
        free(text.data);
        return ok;
    }
#define BJ_LIST_WRITE(tag, type)                                                   \
    case BJ_L_##tag: {                                                             \
        type n;                                                                    \
        return bj_read_##tag(env, value, path, &n) &&                              \
               bj_list_append(env, writer, &n, sizeof(n));                         \
    }
    BJ_LIST_WRITE(date, int64_t)
    BJ_LIST_WRITE(bool, bool)
    BJ_LIST_WRITE(i8, int8_t)
    BJ_LIST_WRITE(u8, uint8_t)
    BJ_LIST_WRITE(i16, int16_t)
    BJ_LIST_WRITE(u16, uint16_t)
    BJ_LIST_WRITE(i32, int32_t)
    BJ_LIST_WRITE(u32, uint32_t)
    BJ_LIST_WRITE(i64, int64_t)
    BJ_LIST_WRITE(u64, uint64_t)
    BJ_LIST_WRITE(f32, float)
    BJ_LIST_WRITE(f64, double)
#undef BJ_LIST_WRITE
    }
    return false;
}

static inline bool bj_read_list(napi_env env, napi_value value, const char *path,
                                bj_bytes *out, const bj_list_spec *spec, bj_values *values) {
    bj_list_writer writer = { .bytes = out, .values = values };
    return bj_list_write(env, value, path, &writer, spec);
}

typedef struct {
    bj_bytes input;
    bj_values *values;
#ifdef BLOOD_JS_CLASS_H
    bj_instances *instances;
    const bj_class *const *types;
#endif
} bj_list_reader;

static bool bj_list_check(napi_env env, bool valid) {
    if (!valid) napi_throw_error(env, "ERR_BLOOD_RESULT", "Blood returned an invalid vector.");
    return valid;
}

// Record fields have no padding. Copy scalars out of possibly unaligned storage.
static bool bj_list_take(napi_env env, bj_list_reader *in, void *out, size_t count) {
    if (!bj_list_check(env, count <= in->input.len)) return false;
    memcpy(out, in->input.data, count);
    in->input.data = (uint8_t *)in->input.data + count;
    in->input.len -= count;
    return true;
}

static napi_value bj_list_read(napi_env env, bj_list_reader *in, const bj_list_spec *spec) {
    if (spec->optional) {
        uint8_t present;
        if (!bj_list_take(env, in, &present, 1)) return NULL;
        if (!present) return bj_make_null(env);
    }
    switch (spec->kind) {
    case BJ_L_instance:
#ifdef BLOOD_JS_CLASS_H
        if (!bj_list_check(env, in->instances && in->instances->next < bj_instance_count(in->instances))) return NULL;
        return bj_next_instance(env, in->instances, in->types);
#endif
    case BJ_L_empty:
        return NULL;
    case BJ_L_tagged: {
        uint32_t index;
        if (!bj_list_take(env, in, &index, sizeof(index)) ||
            !bj_list_check(env, index < spec->count)) return NULL;
        const bj_list_spec *arm = &spec->fields[index];
        bool has_value = arm->kind != BJ_L_empty;
        if (spec->kinds) return has_value ? bj_list_read(env, in, arm) : bj_make_null(env);
        napi_value tag = bj_make_enum(env, index, spec->names, NULL, spec->count);
        if (!tag) return NULL;
        napi_value payload = has_value ? bj_list_read(env, in, arm) : NULL;
        if (has_value && !payload) return NULL;
        return bj_group_result(env, false, has_value ? 2 : 1, (const char *[]){"tag", "value"},
                               (napi_value[]){tag, payload});
    }
#ifdef BLOOD_JS_REFERENCE_H
    case BJ_L_reference: {
        uint64_t slot;
        if (!bj_list_take(env, in, &slot, sizeof(slot))) return NULL;
        return bj_reference_value(env, slot);
    }
#endif
    case BJ_L_map: {
        uint64_t count;
        napi_value result;
        if (!bj_list_take(env, in, &count, sizeof(count)) || !bj_list_check(env, count <= in->input.len) ||
            !bj_ok(env, napi_create_object(env, &result))) return NULL;
        for (uint64_t i = 0; i < count; ++i) {
            napi_handle_scope scope;
            if (!bj_ok(env, napi_open_handle_scope(env, &scope))) return NULL;
            napi_property_descriptor prop = {
                .name = bj_list_read(env, in, &(bj_list_spec){ .kind = BJ_L_str }),
                .attributes = napi_default_jsproperty
            };
            if (prop.name) prop.value = bj_list_read(env, in, spec->fields);
            // Defining the property keeps a key such as __proto__ from changing the object.
            bool ok = prop.value && bj_ok(env, napi_define_properties(env, result, 1, &prop));
            if (!bj_ok(env, napi_close_handle_scope(env, scope)) || !ok) return NULL;
        }
        return result;
    }
    case BJ_L_set: {
        const bj_list_spec list = { .kind = BJ_L_list, .fields = spec->fields };
        napi_value ctor, result, items = bj_list_read(env, in, &list);
        if (!items || !bj_builtin(env, "Set", &ctor) ||
            !bj_ok(env, napi_new_instance(env, ctor, 1, &items, &result))) return NULL;
        return result;
    }
    case BJ_L_list:
    case BJ_L_record:
    case BJ_L_tuple: {
        bool list = spec->kind == BJ_L_list;
        uint64_t count = spec->count;
        if (list && (!bj_list_take(env, in, &count, sizeof(count)) ||
                     !bj_list_check(env, count <= UINT32_MAX && count <= in->input.len))) return NULL;
        napi_value result;
        if (!bj_ok(env, spec->kind == BJ_L_record ? napi_create_object(env, &result)
                        : napi_create_array_with_length(env, count, &result))) return NULL;
        for (uint32_t i = 0; i < count; ++i) {
            char index[16];
            if (list) snprintf(index, sizeof(index), "%u", i);
            napi_handle_scope scope;
            if (!bj_ok(env, napi_open_handle_scope(env, &scope))) return NULL;
            napi_value field = bj_list_read(env, in, &spec->fields[list ? 0 : i]);
            napi_property_descriptor prop = {
                .utf8name = list ? index : spec->names[i], .value = field, .attributes = napi_default_jsproperty
            };
            bool ok = field && bj_ok(env, napi_define_properties(env, result, 1, &prop));
            if (!bj_ok(env, napi_close_handle_scope(env, scope)) || !ok) return NULL;
        }
        return result;
    }
    case BJ_L_opaque: {
        uint64_t slot;
        if (!bj_list_take(env, in, &slot, sizeof(slot))) return NULL;
        return bj_make_opaque(env, in->values, slot, spec->opaque);
    }
    case BJ_L_enum: {
        uint32_t index;
        if (!bj_list_take(env, in, &index, sizeof(index))) return NULL;
        return bj_make_enum(env, index, spec->names, spec->numbers, spec->count);
    }
    case BJ_L_str:
    case BJ_L_json:
    case BJ_L_latin1:
    case BJ_L_utf16:
    case BJ_L_ArrayBuffer:
    case BJ_L_DataView:
    case BJ_L_Uint8ClampedArray:
    case BJ_L_array: {
        uint64_t count;
        size_t width = spec->kind == BJ_L_array ? spec->width : (spec->kind == BJ_L_utf16 ? 2 : 1);
        if (!bj_list_take(env, in, &count, sizeof(count)) ||
            !bj_list_check(env, count <= in->input.len / width)) return NULL;
        bj_bytes view = { .data = in->input.data, .len = count };
        in->input.data = (uint8_t *)in->input.data + count * width;
        in->input.len -= count * width;
        if (spec->kind == BJ_L_array) return bj_make_array(env, view, spec->view, width);
        if (spec->kind == BJ_L_ArrayBuffer || spec->kind == BJ_L_DataView)
            return bj_make_buffer(env, view, spec->kind == BJ_L_DataView);
        if (spec->kind == BJ_L_Uint8ClampedArray)
            return bj_make_array(env, view, napi_uint8_clamped_array, 1);
        if (spec->kind == BJ_L_latin1) return bj_make_units(env, view, false);
        if (spec->kind == BJ_L_utf16) {
            // Strings following variable-sized values may not be aligned for char16_t.
            bj_bytes aligned;
            if (!bj_copy_array(env, view, width, &aligned)) return NULL;
            napi_value text = bj_make_units(env, aligned, true);
            free(aligned.data);
            return text;
        }
        return spec->kind == BJ_L_json ? bj_make_json(env, view) : bj_make_str(env, view);
    }
#define BJ_LIST_READ(tag, type)                                                    \
    case BJ_L_##tag: {                                                             \
        type n;                                                                    \
        if (!bj_list_take(env, in, &n, sizeof(n))) return NULL;                    \
        return bj_make_##tag(env, n);                                              \
    }
    BJ_LIST_READ(date, int64_t)
    BJ_LIST_READ(bool, bool)
    BJ_LIST_READ(i8, int8_t)
    BJ_LIST_READ(u8, uint8_t)
    BJ_LIST_READ(i16, int16_t)
    BJ_LIST_READ(u16, uint16_t)
    BJ_LIST_READ(i32, int32_t)
    BJ_LIST_READ(u32, uint32_t)
    BJ_LIST_READ(i64, int64_t)
    BJ_LIST_READ(u64, uint64_t)
    BJ_LIST_READ(f32, float)
    BJ_LIST_READ(f64, double)
#undef BJ_LIST_READ
    }
    return NULL;
}

static napi_value bj_list_finish(napi_env env, bj_list_reader in, const bj_list_spec *spec) {
    if (in.input.failed) {
        bj_oom(env);
        return NULL;
    }
    napi_value result = bj_list_read(env, &in, spec);
    return result && bj_list_check(env, in.input.len == 0) ? result : NULL;
}

static inline napi_value bj_make_list(napi_env env, bj_bytes input, const bj_list_spec *spec, bj_values *values) {
    return bj_list_finish(env, (bj_list_reader){ .input = input, .values = values }, spec);
}

#ifdef BLOOD_JS_CLASS_H
static inline napi_value bj_make_owning_list(napi_env env, bj_bytes input, const bj_list_spec *spec, bj_values *values,
                                             bj_instances *instances, const bj_class *const *types) {
    input.failed = input.failed || instances->slot.bytes.failed;
    return bj_list_finish(env, (bj_list_reader){ input, values, instances, types }, spec);
}
#endif

#endif
