import {
  baseType,
  isOption,
  type BloodFunction,
  type BloodModule,
  type PlainType,
} from "./types.js"

const types = {
  i32: "int32_t",
  u32: "uint32_t",
  i64: "int64_t",
  u64: "uint64_t",
  f32: "float",
  f64: "double",
  bool: "bool",
  str: "bj_bytes",
  "[u8]": "bj_bytes",
  "Vec<u8>": "bj_bytes",
  "()": "void",
} satisfies Record<PlainType, string>

function converter(type: PlainType): string {
  if (type === "[u8]" || type === "Vec<u8>") return "bytes"
  return type === "()" ? "void" : type
}

function renderFunction(fn: BloodFunction, index: number, async: boolean): string {
  const prefix = async ? "call->" : ""
  const fields: string[] = []
  const checks = [`bj_args(env, info, ${fn.params.length}, argv)`]
  const args: string[] = []
  const cleanup: string[] = []

  function field(type: PlainType, name: string): string {
    fields.push(`${types[type]} ${name}${async ? "" : " = {0}"};`)
    const ref = prefix + name
    if (types[type] === "bj_bytes") cleanup.push(`free(${ref}.data);`)
    return ref
  }

  for (const [i, param] of fn.params.entries()) {
    const type = baseType(param.type)
    const ref = field(type, `arg${i}`)
    const read = `bj_read_${converter(type)}(env, argv[${i}], "${param.name}", &${ref})`
    if (isOption(param.type)) {
      const present = field("bool", `present${i}`)
      checks.push(`bj_present(env, argv[${i}], &${present})`, `(!${present} || ${read})`)
      args.push(present)
    } else {
      checks.push(read)
    }
    if (types[type] === "bj_bytes") args.push(`${ref}.data`, `${ref}.len`)
    else args.push(ref)
  }

  const resultType = baseType(fn.result)
  const result = resultType === "()" ? undefined : field(resultType, "out")
  const usesSink = types[resultType] === "bj_bytes"
  const none = isOption(fn.result) ? field("bool", "none") : undefined
  if (usesSink) args.push(`(uint64_t)(uintptr_t)&${result}`)
  if (none) args.push(`(uint64_t)(uintptr_t)&${none}`)
  const invoke = `${result && !usesSink ? result + " = " : ""}bj_fn_${index}(${args.join(", ")});`
  const make = `bj_make_${converter(resultType)}(env${result ? ", " + result : ""})`
  const convert = none ? `${none} ? bj_make_null(env) : ${make}` : make
  const argv = `napi_value argv[${fn.params.length + 1}];`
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
    ${result ? call : "(void)data;"}
    return ${convert};
}

${release}

${callback} {
    return bj_schedule(env, info, "blood:${fn.name}", sizeof(${id}),
                       ${id}_read, ${id}_run, ${id}_value, ${release ? id + "_release" : "NULL"});
}`
}

export function renderAddon(mod: BloodModule, asyncNames: ReadonlySet<string>): string {
  const callbacks = mod.functions.map((fn, i) => renderFunction(fn, i, asyncNames.has(fn.name)))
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
