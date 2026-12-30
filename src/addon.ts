import {
  binding,
  direct,
  numeric,
  scalarCType,
  type Shape,
  type Binding,
  type BloodModule,
} from "./types.js"

function strings(values: string[]) {
  return `(const char*[]){${values.map((x) => JSON.stringify(x)).join(", ")}}`
}

function renderFunction(fn: Binding, index: number, async: boolean): string {
  const prefix = async ? "call->" : ""
  const fields: string[] = []
  const handles: string[] = []
  const checks = [`bj_args(env, info, ${fn.params.length}, argv)`]
  const args: string[] = []
  const cleanup: string[] = []
  function field(type: string) {
    const id = "v" + fields.length
    fields.push(`${type} ${id}${async ? "" : " = {0}"};`)
    return prefix + id
  }
  function input(value: Shape, source: string, path: string) {
    if (value.kind !== "leaf") {
      checks.push(
        `bj_group(env, ${source}, "${path}", ${value.kind === "tuple" ? value.fields.length : -1})`,
      )
      for (const child of value.fields) {
        const handle = "prop" + handles.length
        handles.push(handle)
        const key = path + "." + child.name
        checks.push(`bj_get(env, ${source}, "${child.name}", "${key}", &${handle})`)
        input(child.value, handle, key)
      }
      return
    }
    const { type, element, enumeration } = value
    if (type === "()") throw new TypeError("A unit parameter has no runtime value.")
    const bytes = type === "str" || type === "array"
    const ref = field(bytes ? "bj_bytes" : scalarCType(type))
    const params = `env, ${source}, "${path}", &${ref}`
    let read = `bj_read_${type}(${params})`
    if (element) {
      const [c, js, kind] = numeric[element]
      read = `bj_read_array(${params}, ${kind}, sizeof(${c}), "a ${js}")`
    }
    if (enumeration)
      read = `bj_read_enum(${params}, ${strings(enumeration.variants)}, ${enumeration.variants.length})`
    if (value.optional) {
      const present = field("bool")
      checks.push(`bj_present(env, ${source}, &${present})`)
      read = `(!${present} || ${read})`
      args.push(present)
    }
    checks.push(read)
    if (bytes) {
      cleanup.push(`free(${ref}.data);`)
      args.push(ref + ".data", ref + ".len")
    } else args.push(ref)
  }
  for (const [i, param] of fn.params.entries()) input(param.value, `argv[${i}]`, param.name)
  let assignment = ""
  function slot(bytes: boolean) {
    const ref = field("bj_slot")
    args.push(`(uint64_t)(uintptr_t)&${ref}`)
    if (bytes) cleanup.push(`free(${ref}.bytes.data);`)
    return ref
  }
  function output(value: Shape, root = false): string {
    if (value.kind !== "leaf") {
      const values = value.fields.map((f) => output(f.value))
      const keys = strings(value.fields.map((f) => f.name))
      return `bj_group_result(env, ${value.kind === "tuple"}, ${values.length}, ${keys}, (napi_value[]){${values.join(", ")}})`
    }
    const { type, element, enumeration } = value
    if (type === "()") return "bj_make_void(env)"
    const bytes = type === "str" || type === "array"
    const simple = root && direct(value)
    const ref = simple ? field(scalarCType(value.type)) : slot(bytes)
    if (simple) assignment = ref + " = "
    const item = simple ? ref : ref + "." + (bytes ? "bytes" : type === "bool" ? "flag" : type)
    let result = `bj_make_${type}(env, ${item})`
    if (element) {
      const [c, , kind] = numeric[element]
      result = `bj_make_array(env, ${item}, ${kind}, sizeof(${c}))`
    }
    if (enumeration)
      result = `bj_make_enum(env, ${item}, ${strings(enumeration.variants)}, ${enumeration.variants.length})`
    return value.optional ? `${ref}.missing ? bj_make_null(env) : ${result}` : result
  }
  let convert = output(fn.result, true)
  if (fn.error) {
    const error = slot(true)
    convert = `${error}.missing ? bj_throw_result(env, ${error}.bytes) : ${convert}`
  }
  const invoke = `${assignment}bj_fn_${index}(${args.join(", ")});`
  const argv = `napi_value argv[${fn.params.length + 1}]${handles.length ? ", " + handles.join(", ") : ""};`
  const read = checks.join(" &&\n        ")
  const id = `bj_call_${index}`
  const callback = `static napi_value bj_callback_${index}(napi_env env, napi_callback_info info)`

  if (!async) {
    return `${callback} {
    ${argv}
    ${fields.join("\n    ")}
    napi_value value = NULL;
    if (${read}) {
        ${invoke}
        if (blood_last_trap_code() != 0) {
            napi_throw_error(env, "ERR_BLOOD_TRAP", blood_last_trap_msg());
        } else {
            value = ${convert};
        }
    }
    ${cleanup.join("\n    ")}
    return value;
}`
  }

  const call = `${id} *call = data;`
  const release = cleanup.length
    ? `static void ${id}_release(void *data) {
    ${call}
    ${cleanup.join("\n    ")}
}`
    : ""

  return `typedef struct {
    bj_task task;
    ${fields.join("\n    ")}
} ${id};

static bool ${id}_read(napi_env env, napi_callback_info info, void *data) {
    ${fn.params.length ? call : "(void)data;"}
    ${argv}
    return ${read};
}

static void ${id}_run(void *data) {
    ${fields.length ? call : "(void)data;"}
    ${invoke}
}

static napi_value ${id}_value(napi_env env, void *data) {
    ${fn.error || fn.result.kind !== "leaf" || fn.result.type !== "()" ? call : "(void)data;"}
    return ${convert};
}

${release}

${callback} {
    return bj_schedule(env, info, "blood:${fn.name}", sizeof(${id}),
                       ${id}_read, ${id}_run, ${id}_value, ${release ? id + "_release" : "NULL"});
}`
}

export function renderAddon(mod: BloodModule, asyncNames: ReadonlySet<string>): string {
  const callbacks = mod.functions.map((fn, i) =>
    renderFunction(binding(fn), i, asyncNames.has(fn.name)),
  )
  const descriptors = mod.functions.map(
    ({ name }, i) =>
      `{ .utf8name = "${name}", .method = bj_callback_${i}, .attributes = napi_default_jsproperty },`,
  )
  return `#include "bridge.h"
#include "runtime.h"
${asyncNames.size ? '#include "async.h"' : ""}

${callbacks.join("\n\n")}

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        ${descriptors.join("\n        ")}
    };
    if (!bj_ok(env, napi_define_properties(env, exports, ${descriptors.length}, methods))) return NULL;
    return exports;
}
`
}
