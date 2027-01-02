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
        BJ_L_recursive, BJ_L_instance, BJ_L_checked, BJ_L_date, BJ_L_timestamp, BJ_L_bool, BJ_L_i8, BJ_L_u8, BJ_L_i16, BJ_L_u16, BJ_L_i32, BJ_L_u32,
        BJ_L_i64, BJ_L_u64, BJ_L_f32, BJ_L_f64
    } kind;
    bool optional;
    bool fallback;
    // The length of an array, which is in `count`, is part of its type.
    bool fixed;
    uint32_t count;
    napi_typedarray_type view;
    const char *const *names;
    const double *numbers;
    const napi_valuetype *kinds;
    const struct bj_list_spec *fields;
    // The property that names a variant. One with a name has its fields beside this property.
    const char *tag;
    const char *variant;
    size_t width;
    const char *description;
    // Reads a number whose type has a rule.
    bool (*read)(napi_env env, napi_value value, const char *name, void *out);
    bj_json_kind json;
    bj_opaque_kind opaque;
} bj_list_spec;

// A type that contains itself has no greatest depth, but the stack of a thread has an end.
// Each object and array around a value is one level.
#define BJ_MAX_LEVELS 512

typedef struct {
    bj_bytes *bytes;
    bj_values *values;
    size_t capacity;
    // Names the current value in an error. All levels share one buffer to save stack space.
    const char *name;
    char path[256];
    size_t end;
} bj_list_writer;

// Add a part to the path and return the previous end, which restores it.
static size_t bj_path_enter(bj_list_writer *writer, const char *part, size_t len) {
    size_t end = writer->end, room = sizeof(writer->path) - 1 - end;
    if (room) {
        writer->path[end] = '.';
        if (len >= room) len = room - 1;
        if (len) memcpy(writer->path + end + 1, part, len);
        writer->end = end + 1 + len;
        writer->path[writer->end] = 0;
    }
    return end;
}

static void bj_path_leave(bj_list_writer *writer, size_t end) {
    writer->path[writer->end = end] = 0;
}

// An object or array between two of its parts. V8 ends the process if it collects garbage while
// native code is far beyond the end of the JavaScript stack, so deep values must not use it up.
typedef struct {
    const bj_list_spec *spec;
    napi_value value, keys;
    napi_handle_scope scope;
    size_t end;
    uint32_t i, count, level;
    // A part is being converted, in a scope of its own.
    bool open;
} bj_list_frame;

typedef struct {
    bj_list_frame *frames;
    uint32_t depth, capacity;
    bj_list_frame first[8];
} bj_list_frames;

static inline void bj_list_start(bj_list_frames *all) {
    all->frames = all->first;
    all->depth = 0;
    all->capacity = sizeof(all->first) / sizeof(*all->first);
}

static BJ_OUTLINE bool bj_list_grow(napi_env env, bj_list_frames *all) {
    bj_list_frame *frames = malloc(2 * all->capacity * sizeof(*frames));
    if (!frames) return bj_oom(env);
    memcpy(frames, all->frames, all->depth * sizeof(*frames));
    if (all->frames != all->first) free(all->frames);
    all->frames = frames;
    all->capacity *= 2;
    return true;
}

static inline bj_list_frame *bj_list_push(napi_env env, bj_list_frames *all, const bj_list_spec *spec, uint32_t level) {
    if (all->depth == all->capacity && !bj_list_grow(env, all)) return NULL;
    bj_list_frame *frame = &all->frames[all->depth++];
    *frame = (bj_list_frame){ .spec = spec, .level = level };
    return frame;
}

// An error leaves the scopes of all frames open.
static inline void bj_list_stop(napi_env env, bj_list_frames *all) {
    while (all->depth) {
        const bj_list_frame *frame = &all->frames[--all->depth];
        if (frame->open) napi_close_handle_scope(env, frame->scope);
    }
    if (all->frames != all->first) free(all->frames);
}

// The layout of a part. A map, a set or a list has the same one for all of them.
static inline const bj_list_spec *bj_list_field(const bj_list_spec *spec, uint32_t i) {
    bool same = spec->kind == BJ_L_map || spec->kind == BJ_L_set || spec->kind == BJ_L_list;
    return &spec->fields[same ? 0 : i];
}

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

// Check an object or array, write how many parts it has, and find the keys of a map.
static BJ_OUTLINE bool bj_list_open(napi_env env, napi_value *value, bj_list_writer *writer,
                                    const bj_list_spec *spec, napi_value *keys, uint32_t *count) {
    const char *path = writer->path;
    *count = spec->count;
    if (spec->kind == BJ_L_record) return bj_group(env, *value, path, -1);
    if (spec->kind == BJ_L_tuple) return bj_group(env, *value, path, (int)spec->count);
    if (spec->kind == BJ_L_map) {
        if (!bj_plain_object(env, *value, path) ||
            !bj_ok(env, napi_get_all_property_names(env, *value, napi_key_own_only,
                                                    napi_key_enumerable | napi_key_skip_symbols,
                                                    napi_key_numbers_to_strings, keys))) return false;
    } else {
        // The items of a set become an ordinary list.
        bool array;
        if ((spec->kind == BJ_L_set && !bj_set_items(env, *value, path, value)) ||
            !bj_ok(env, napi_is_array(env, *value, &array))) return false;
        if (!array) return bj_invalid(env, path, "an array", false);
        *keys = *value;
    }
    return bj_ok(env, napi_get_array_length(env, *keys, count)) &&
           (!spec->fixed || bj_sized(env, *count, spec->count, path, "an array")) &&
           bj_list_length(env, writer, *count);
}

// Read a part of an object or array, and add its name to the path.
static BJ_OUTLINE bool bj_list_next(napi_env env, napi_value value, napi_value keys, uint32_t i, bj_list_writer *writer,
                                    const bj_list_spec *spec, napi_value *part, bool *given) {
    const char *path = writer->path;
    *given = true;
    if (spec->kind == BJ_L_map) {
        napi_value name;
        bj_bytes text = {0};
        bool ok = bj_ok(env, napi_get_element(env, keys, i, &name)) && bj_read_str(env, name, path, &text) &&
                  bj_list_text(env, writer, text);
        bj_path_enter(writer, text.data, text.len);
        free(text.data);
        return ok && bj_get_own(env, value, name, path, part);
    }
    char index[16];
    const char *name = index;
    bool group = spec->kind == BJ_L_record || spec->kind == BJ_L_tuple;
    if (group) name = spec->names[i];
    else snprintf(index, sizeof(index), "%u", i);
    bj_path_enter(writer, name, strlen(name));
    if (!group || !spec->fields[i].fallback) return bj_get(env, value, name, path, part);
    return bj_find(env, value, name, path, part) && bj_given(env, *part, given) &&
           bj_list_append(env, writer, given, 1);
}

// Write the index of a variant, and replace the value and its spec by those of the variant.
static BJ_OUTLINE bool bj_list_select(napi_env env, napi_value *value, bj_list_writer *writer, const bj_list_spec **spec) {
    const char *path = writer->path;
    const bj_list_spec *from = *spec;
    uint32_t index;
    if (from->kinds) {
        if (!bj_read_union(env, *value, path, &index, from->kinds, from->count)) return false;
        *spec = &from->fields[index];
        return bj_list_append(env, writer, &index, sizeof(index));
    }
    napi_value tag;
    const char *key = from->tag ? from->tag : "tag";
    if (!bj_group(env, *value, path, -1)) return false;
    size_t end = bj_path_enter(writer, key, strlen(key));
    if (!bj_get(env, *value, key, path, &tag) ||
        !bj_read_enum(env, tag, path, &index, from->names, NULL, from->count) ||
        !bj_list_append(env, writer, &index, sizeof(index))) return false;
    bj_path_leave(writer, end);
    *spec = &from->fields[index];
    if ((*spec)->variant) return true;
    if ((*spec)->kind == BJ_L_empty) return bj_no_payload(env, *value, path);
    bj_path_enter(writer, "value", 5);
    return bj_get(env, *value, "value", path, value);
}

// Write a value that cannot contain another one.
static BJ_OUTLINE bool bj_list_write_part(napi_env env, napi_value value, bj_list_writer *writer,
                                          const bj_list_spec *spec) {
    const char *path = writer->path;
    switch (spec->kind) {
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
        ok = ok && (!spec->fixed || bj_sized(env, view.len, spec->count, path, spec->description));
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
    case BJ_L_checked: {
        uint64_t n;
        return spec->read(env, value, path, &n) && bj_list_append(env, writer, &n, spec->width);
    }
#define BJ_LIST_WRITE(tag, type)                                                   \
    case BJ_L_##tag: {                                                             \
        type n;                                                                    \
        return bj_read_##tag(env, value, path, &n) &&                              \
               bj_list_append(env, writer, &n, sizeof(n));                         \
    }
    BJ_LIST_WRITE(date, int64_t)
    BJ_LIST_WRITE(timestamp, int64_t)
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
    // Blood only borrows the instances among its arguments, so none arrives in a collection.
    default:
        return false;
    }
}

// Write a value, or open an object or array whose parts come next.
static bool bj_list_enter(napi_env env, napi_value value, bj_list_writer *writer,
                          const bj_list_spec *spec, uint32_t level, bj_list_frames *all) {
    for (;;) {
        if (spec->kind == BJ_L_recursive) {
            if (level >= BJ_MAX_LEVELS)
                return bj_invalid(env, writer->name, "a value with at most 512 levels", true);
            spec = spec->fields;
        }
        if (spec->optional) {
            bool present;
            if (!bj_present(env, value, &present) || !bj_list_append(env, writer, &present, 1)) return false;
            if (!present) return true;
        }
        if (spec->kind != BJ_L_tagged) break;
        // The value inside a variant comes last, so it can take the place of the variant.
        bool tagged = !spec->kinds;
        if (!bj_list_select(env, &value, writer, &spec)) return false;
        if (spec->kind == BJ_L_empty) return true;
        if (tagged && !spec->variant) ++level;
    }
    switch (spec->kind) {
    case BJ_L_map:
    case BJ_L_set:
    case BJ_L_list:
    case BJ_L_record:
    case BJ_L_tuple: {
        bj_list_frame *frame = bj_list_push(env, all, spec, level);
        if (!frame) return false;
        frame->value = value;
        frame->end = writer->end;
        return bj_list_open(env, &frame->value, writer, spec, &frame->keys, &frame->count);
    }
    default:
        return bj_list_write_part(env, value, writer, spec);
    }
}

static bool bj_list_write(napi_env env, napi_value value, bj_list_writer *writer, const bj_list_spec *spec) {
    bj_list_frames all;
    bj_list_start(&all);
    bool ok = bj_list_enter(env, value, writer, spec, 0, &all);
    while (ok && all.depth) {
        bj_list_frame *frame = &all.frames[all.depth - 1];
        if (frame->open) {
            frame->open = false;
            ok = bj_ok(env, napi_close_handle_scope(env, frame->scope));
            bj_path_leave(writer, frame->end);
        }
        if (frame->i == frame->count) {
            --all.depth;
            continue;
        }
        uint32_t i = frame->i++;
        bool given;
        ok = ok && (frame->open = bj_ok(env, napi_open_handle_scope(env, &frame->scope))) &&
             bj_list_next(env, frame->value, frame->keys, i, writer, frame->spec, &value, &given) &&
             (!given || bj_list_enter(env, value, writer, bj_list_field(frame->spec, i), frame->level + 1, &all));
    }
    bj_list_stop(env, &all);
    return ok;
}

static inline bool bj_read_list(napi_env env, napi_value value, const char *path,
                                bj_bytes *out, const bj_list_spec *spec, bj_values *values) {
    bj_list_writer writer = { .bytes = out, .values = values, .name = path };
    writer.end = (size_t)snprintf(writer.path, sizeof(writer.path), "%s", path);
    if (writer.end >= sizeof(writer.path)) writer.end = sizeof(writer.path) - 1;
    return bj_list_write(env, value, &writer, spec);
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

// Make a value that cannot contain another one.
static BJ_OUTLINE napi_value bj_list_read_part(napi_env env, bj_list_reader *in, const bj_list_spec *spec) {
    switch (spec->kind) {
#ifdef BLOOD_JS_CLASS_H
    case BJ_L_instance:
        if (!bj_list_check(env, in->instances && in->instances->next < bj_instance_count(in->instances))) return NULL;
        return bj_next_instance(env, in->instances, in->types);
#endif
#ifdef BLOOD_JS_REFERENCE_H
    case BJ_L_reference: {
        uint64_t slot;
        if (!bj_list_take(env, in, &slot, sizeof(slot))) return NULL;
        return bj_reference_value(env, slot);
    }
#endif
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
    case BJ_L_timestamp:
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
    default:
        return NULL;
    }
}

// Take the number of parts, and make an object or array for them.
static BJ_OUTLINE napi_value bj_list_begin(napi_env env, bj_list_reader *in, const bj_list_spec *spec, uint32_t *count) {
    napi_value result;
    uint64_t length = spec->count;
    if (spec->kind != BJ_L_record && spec->kind != BJ_L_tuple &&
        (!bj_list_take(env, in, &length, sizeof(length)) ||
         !bj_list_check(env, length <= UINT32_MAX && length <= in->input.len))) return NULL;
    *count = (uint32_t)length;
    bool object = spec->kind == BJ_L_record || spec->kind == BJ_L_map;
    if (!bj_ok(env, object ? napi_create_object(env, &result)
                           : napi_create_array_with_length(env, length, &result))) return NULL;
    if (!spec->variant) return result;
    napi_property_descriptor tag = { .utf8name = spec->tag, .attributes = napi_default_jsproperty };
    return bj_ok(env, napi_create_string_utf8(env, spec->variant, NAPI_AUTO_LENGTH, &tag.value)) &&
           bj_ok(env, napi_define_properties(env, result, 1, &tag)) ? result : NULL;
}

// Defining a property keeps a key such as __proto__ from changing the object.
static BJ_OUTLINE bool bj_list_define(napi_env env, napi_value object, napi_value key, const bj_list_spec *spec,
                                      uint32_t i, napi_value value) {
    char index[16];
    napi_property_descriptor prop = { .name = key, .value = value, .attributes = napi_default_jsproperty };
    if (spec->kind == BJ_L_record || spec->kind == BJ_L_tuple) prop.utf8name = spec->names[i];
    else if (!key) {
        snprintf(index, sizeof(index), "%u", i);
        prop.utf8name = index;
    }
    return bj_ok(env, napi_define_properties(env, object, 1, &prop));
}

static BJ_OUTLINE napi_value bj_list_make_set(napi_env env, napi_value items) {
    napi_value ctor, result;
    return bj_builtin(env, "Set", &ctor) && bj_ok(env, napi_new_instance(env, ctor, 1, &items, &result)) ? result : NULL;
}

static BJ_OUTLINE napi_value bj_list_make_tagged(napi_env env, const bj_list_spec *spec, uint32_t index, napi_value value) {
    napi_value tag = bj_make_enum(env, index, spec->names, NULL, spec->count);
    return tag ? bj_group_result(env, false, value ? 2 : 1, (const char *[]){spec->tag ? spec->tag : "tag", "value"},
                                 (napi_value[]){tag, value}) : NULL;
}

// Make a value, or an object or array whose parts come next.
static bool bj_list_make(napi_env env, bj_list_reader *in, const bj_list_spec *spec, uint32_t level,
                         bj_list_frames *all, napi_value *value) {
    uint32_t index = 0;
    for (;;) {
        if (spec->kind == BJ_L_recursive) {
            if (level >= BJ_MAX_LEVELS) {
                napi_throw_error(env, "ERR_BLOOD_RESULT", "Blood returned a value with more than 512 levels.");
                return false;
            }
            spec = spec->fields;
        }
        if (spec->optional) {
            uint8_t present;
            if (!bj_list_take(env, in, &present, 1)) return false;
            if (!present) return (*value = bj_make_null(env));
        }
        if (spec->kind != BJ_L_tagged) break;
        if (!bj_list_take(env, in, &index, sizeof(index)) ||
            !bj_list_check(env, index < spec->count)) return false;
        // A union has no object around the value of its variant. A record can hold the tag itself.
        if (!spec->kinds && !spec->fields[index].variant) break;
        spec = &spec->fields[index];
        if (spec->kind == BJ_L_empty) return (*value = bj_make_null(env));
    }
    bj_list_frame *frame;
    switch (spec->kind) {
    case BJ_L_tagged:
        if (spec->fields[index].kind == BJ_L_empty)
            return (*value = bj_list_make_tagged(env, spec, index, NULL));
        if (!(frame = bj_list_push(env, all, spec, level))) return false;
        // Only the value of this variant follows, and the object around it is made after it.
        frame->i = index;
        frame->count = index + 1;
        return true;
    case BJ_L_map:
    case BJ_L_set:
    case BJ_L_list:
    case BJ_L_record:
    case BJ_L_tuple:
        return (frame = bj_list_push(env, all, spec, level)) &&
               (frame->value = bj_list_begin(env, in, spec, &frame->count));
    default:
        return (*value = bj_list_read_part(env, in, spec));
    }
}

static inline napi_value bj_list_end(napi_env env, const bj_list_frame *frame, napi_value last) {
    switch (frame->spec->kind) {
    case BJ_L_tagged: return bj_list_make_tagged(env, frame->spec, frame->i - 1, last);
    case BJ_L_set: return bj_list_make_set(env, frame->value);
    default: return frame->value;
    }
}

static napi_value bj_list_read(napi_env env, bj_list_reader *in, const bj_list_spec *spec) {
    static const bj_list_spec name = { .kind = BJ_L_str };
    bj_list_frames all;
    bj_list_start(&all);
    napi_value value = NULL;
    bool ok = bj_list_make(env, in, spec, 0, &all, &value);
    while (ok && all.depth) {
        bj_list_frame *frame = &all.frames[all.depth - 1];
        if (frame->open) {
            // The handle of this part ends with its scope.
            ok = bj_list_define(env, frame->value, frame->keys, frame->spec, frame->i - 1, value);
            frame->open = false;
            ok = bj_ok(env, napi_close_handle_scope(env, frame->scope)) && ok;
        }
        if (frame->i == frame->count) {
            ok = ok && (value = bj_list_end(env, frame, value));
            --all.depth;
            continue;
        }
        uint32_t i = frame->i++;
        // The object around the value of a variant needs the handle of this value.
        bool alone = frame->spec->kind == BJ_L_tagged;
        ok = ok && (alone || (frame->open = bj_ok(env, napi_open_handle_scope(env, &frame->scope)))) &&
             (frame->spec->kind != BJ_L_map || (frame->keys = bj_list_read_part(env, in, &name))) &&
             bj_list_make(env, in, bj_list_field(frame->spec, i), frame->level + 1, &all, &value);
    }
    bj_list_stop(env, &all);
    return ok ? value : NULL;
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
