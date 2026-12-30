import {
  binding,
  classes,
  direct,
  numeric,
  scalarCType,
  type Shape,
  type Leaf,
  type Binding,
  type BloodModule,
} from "./types.js"

function strings(values: string[]) {
  return `(const char*[]){${values.map((x) => JSON.stringify(x)).join(", ")}}`
}

function callbackBridge({ symbol, params, result }: NonNullable<Leaf["callback"]>) {
  const args = params.flatMap((t, i) =>
    t === "str" || t === "[u8]"
      ? [`const uint8_t *a${i}`, `size_t len${i}`]
      : [`${t === "JSValue" ? "uint64_t" : scalarCType(t)} a${i}`],
  )
  const bytes = result === "str" || result === "Vec<u8>"
  const ret =
    result === "()" ? "void" : bytes || result === "JSValue" ? "uint64_t" : scalarCType(result)
  const values = params.map((t, i) => {
    const view = `(bj_bytes){.data = (void *)frame->a${i}, .len = frame->len${i}}`
    if (t === "JSValue") return `bj_lookup(env, cb->values, frame->a${i})`
    if (t === "str") return `bj_make_str(env, ${view})`
    if (t === "[u8]") return `bj_make_array(env, ${view}, napi_uint8_array, 1)`
    return `bj_make_${t}(env, frame->a${i})`
  })
  const read =
    result === "()"
      ? "true"
      : result === "JSValue"
        ? "bj_retain(env, cb->values, out, &frame->result)"
        : result === "Vec<u8>"
          ? 'bj_read_array(env, out, "callback result", &cb->reply, napi_uint8_array, 1, "a Uint8Array")'
          : `bj_read_${result}(env, out, "callback result", ${bytes ? "&cb->reply" : "&frame->result"})`
  const invoke = `bj_invoke(cb, ${params.length}, ${params.length ? "argv" : "NULL"}, &out)`
  return `typedef struct {
    bj_request request;
    ${args.map((a) => a + ";").join("\n    ")}
    ${result === "()" || bytes ? "" : ret + " result;"}
} frame_${symbol};

static bool consume_${symbol}(bj_request *request, napi_value out) {
    ${
      result === "()"
        ? "(void)request; (void)out;"
        : `bj_callback *cb = request->callback;
    napi_env env = cb->env;`
    }
    ${result !== "()" && !bytes ? `frame_${symbol} *frame = (frame_${symbol} *)request;` : ""}
    return ${read};
}

static bool deliver_${symbol}(bj_request *request) {
    ${values.length ? `frame_${symbol} *frame = (frame_${symbol} *)request;` : ""}
    bj_callback *cb = request->callback;
    napi_env env = cb->env;
    napi_handle_scope scope;
    if (!bj_ok(env, napi_open_handle_scope(env, &scope))) return false;
    napi_value out;
    ${values.length ? `napi_value argv[] = { ${values.join(", ")} };` : ""}
    bool ok = ${invoke} && (cb->receive ? cb->receive(request, out) : request->consume(request, out));
    return bj_ok(env, napi_close_handle_scope(env, scope)) && ok;
}

${ret} bj_${symbol}(${["uint64_t ctx", ...args].join(", ")}) {
    bj_callback *cb = (bj_callback *)(uintptr_t)ctx;
    frame_${symbol} frame = {
        .request = { .callback = cb, .invoke = deliver_${symbol}, .consume = consume_${symbol} },
        ${params.map((t, i) => `.a${i} = a${i},` + (t === "str" || t === "[u8]" ? ` .len${i} = len${i},` : "")).join("\n        ")}
    };
    cb->failed = !(cb->send ? cb->send(&frame.request) : frame.request.invoke(&frame.request));
    ${result === "()" ? "" : bytes ? "return cb->reply.len;" : "return frame.result;"}
}`
}

function renderFunction(
  fn: Binding,
  index: number,
  async: boolean,
  bridges: Map<string, string>,
): string {
  // A later getter or callback can detach an earlier argument before Blood reads it.
  const canBorrow =
    !async &&
    !fn.member &&
    fn.params.every(
      ({ value }) =>
        value.kind === "leaf" && !value.callback && !value.opaque && !value.json && !value.encoding,
    )
  const borrowed: string[] = []
  const prefix = async ? "call->" : ""
  const fields: string[] = []
  const handles: string[] = []
  const checks = [`${async ? "bj_async_args" : "bj_args"}(env, info, ${fn.params.length}, argv)`]
  const args: string[] = []
  const owner = fn.member?.owner
  const ctor = fn.member?.kind === "new"
  const method = fn.member?.kind === "method"
  if (method) args.push("instance->handle")
  const cleanup: string[] = []
  let localStrings = 0
  let opaque = false
  function table() {
    opaque = true
    return async ? "&call->task.values" : "&values"
  }
  function field(type: string) {
    const id = "v" + fields.length
    fields.push(`${type} ${id}${async ? "" : " = {0}"};`)
    return prefix + id
  }
  function property(source: string, key: string, path: string) {
    const handle = "prop" + handles.length
    handles.push(handle)
    checks.push(`bj_get(env, ${source}, "${key}", "${path}.${key}", &${handle})`)
    return handle
  }
  function input(value: Shape, source: string, path: string) {
    if (value.kind === "tagged") {
      const ref = field("uint32_t")
      args.push(ref)
      checks.push(`bj_group(env, ${source}, "${path}", -1)`)
      const tag = property(source, "tag", path)
      const names = strings(value.variants.map((v) => v.name))
      checks.push(
        `bj_read_enum(env, ${tag}, "${path}.tag", &${ref}, ${names}, ${value.variants.length})`,
      )
      for (const [i, arm] of value.variants.entries()) {
        const start = checks.length
        if (arm.payload) input(arm.payload, property(source, "value", path), path + ".value")
        else checks.push(`bj_no_payload(env, ${source}, "${path}")`)
        const selected = checks.splice(start)
        checks.push(`(${ref} != ${i} || (${selected.join(" && ")}))`)
      }
      return
    }
    if (value.kind !== "leaf") {
      checks.push(
        `bj_group(env, ${source}, "${path}", ${value.kind === "tuple" ? value.fields.length : -1})`,
      )
      for (const child of value.fields) {
        input(child.value, property(source, child.name, path), path + "." + child.name)
      }
      return
    }
    const { type, element, enumeration } = value
    if (value.callback) {
      const ref = field("bj_callback")
      borrowed.push(ref + ".failed")
      if (value.callback.result === "str" || value.callback.result === "Vec<u8>")
        cleanup.push(`free(${ref}.reply.data);`)
      bridges.set(value.callback.symbol, callbackBridge(value.callback))
      checks.push(
        async
          ? `bj_worker_callback(env, ${source}, "${path}", &${ref}, &call->task.channel, ${!!value.callback.awaited})`
          : `bj_read_callback(env, ${source}, "${path}", &${ref})`,
      )
      if (value.callback.params.includes("JSValue") || value.callback.result === "JSValue")
        checks.push(`((${ref}.values = ${table()}), true)`)
      args.push(`(uint64_t)(uintptr_t)&${ref}`)
      return
    }
    if (type === "()") throw new TypeError("A unit parameter has no runtime value.")
    const bytes = type === "str" || type === "array"
    const ref = field(bytes ? "bj_bytes" : scalarCType(type))
    const params = `env, ${source}, "${path}", &${ref}`
    let read = value.opaque
      ? `bj_retain(env, ${table()}, ${source}, &${ref})`
      : `bj_read_${type}(${params})`
    if (value.json)
      read = `bj_read_json(${params}, ${value.json.element === "str" ? "BJ_STRINGS" : value.json.element === "bool" ? "BJ_BOOLEANS" : "BJ_JSON"}, ${value.json.depth})`
    const borrow = canBorrow && element && !value.owned
    // Bound local UTF-8 storage even for signatures with many strings.
    const local = canBorrow && type === "str" && !value.optional && localStrings < 2
    if (local) {
      localStrings++
      fields.push(`char ${ref}_utf8[BJ_LOCAL_STR_CAPACITY];`)
      read = `bj_read_local_str(${params}, ${ref}_utf8)`
    }
    if (element) {
      const [c, js, kind] = numeric[element]
      read = `bj_${borrow ? "borrow" : "read"}_array(${params}, ${kind}, sizeof(${c}), "a ${js}")`
    }
    if (value.encoding)
      read =
        value.encoding === "path"
          ? `bj_read_path(${params})`
          : `bj_read_units(${params}, ${value.encoding === "utf16"})`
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
      if (local) cleanup.push(`if (${ref}.data != ${ref}_utf8) free(${ref}.data);`)
      else if (!borrow) cleanup.push(`free(${ref}.data);`)
      args.push(ref + ".data", ref + ".len")
    } else args.push(ref)
  }
  for (const [i, param] of fn.params.entries()) input(param.value, `argv[${i}]`, param.name)
  let directResult = ""
  function slot(bytes: boolean) {
    const ref = field("bj_slot")
    args.push(`(uint64_t)(uintptr_t)&${ref}`)
    if (bytes) cleanup.push(`free(${ref}.bytes.data);`)
    return ref
  }
  function output(value: Shape, root = false): string {
    if (value.kind === "tagged") {
      const tag = slot(false) + ".u32"
      const names = strings(value.variants.map((v) => v.name))
      const flags = value.variants.map((v) => v.payload !== null)
      const selected = value.variants
        .map((v, i) => (v.payload ? `${tag} == ${i} ? ${output(v.payload)} : ` : ""))
        .join("")
      return `bj_tagged_result(env, ${tag}, ${names}, ${flags.length}, (const bool[]){${flags.join(", ")}}, ${selected}NULL)`
    }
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
    if (simple) directResult = ref
    const item = simple ? ref : ref + "." + (bytes ? "bytes" : type === "bool" ? "flag" : type)
    let result = value.opaque
      ? `bj_lookup(env, ${table()}, ${item})`
      : `bj_make_${type}(env, ${item})`
    if (value.json) result = `bj_make_json(env, ${item})`
    if (element) {
      const [c, , kind] = numeric[element]
      result = `bj_make_array(env, ${item}, ${kind}, sizeof(${c}))`
    }
    if (value.encoding && value.encoding !== "path")
      result = `bj_make_units(env, ${item}, ${value.encoding === "utf16"})`
    if (enumeration)
      result = `bj_make_enum(env, ${item}, ${strings(enumeration.variants)}, ${enumeration.variants.length})`
    return value.optional ? `${ref}.missing ? bj_make_null(env) : ${result}` : result
  }
  let convert = output(fn.result, true)
  if (ctor) convert = `bj_attach(env, receiver, ${directResult}, &bj_type_${owner})`
  if (fn.error) {
    const error = slot(true)
    convert = `${error}.missing ? bj_throw_result(env, ${error}.bytes) : ${convert}`
  }
  const invoke = `${directResult ? directResult + " = " : ""}bj_fn_${index}(${args.join(", ")});`
  const argv = `napi_value argv[${fn.params.length + 1}]${handles.length ? ", " + handles.join(", ") : ""};`
  if (async) checks.push(`bj_watch(env, argv[${fn.params.length}], &call->task.cancel)`)
  const read = checks.join(" &&\n        ")
  const id = `bj_call_${index}`
  const callback = `static napi_value bj_callback_${index}(napi_env env, napi_callback_info info)`

  if (!async) {
    if (opaque) {
      fields.push("bj_values values = {0};")
      cleanup.push("bj_clear_values(env, &values);")
    }
    const retire = method ? "bj_retire(instance);" : ""
    return `${callback} {
    ${argv}
    ${fields.join("\n    ")}
    napi_value value = NULL;
    ${ctor ? "napi_value receiver; if (!bj_new_target(env, info, &receiver)) return NULL;" : method ? "bj_instance *instance = bj_receiver(env, info, false); if (!instance) return NULL; instance->busy = true;" : ""}
    if (${read}) {
        ${invoke}
        ${
          borrowed.length
            ? `if (${borrowed.join(" || ")}) {
            // The callback's exception already belongs to this environment.
            ${retire}
            value = NULL;
        } else `
            : ""
        }if (blood_last_trap_code() != 0) {
            napi_throw_error(env, "ERR_BLOOD_TRAP", blood_last_trap_msg());
            ${retire}
        } else {
            value = ${convert};
        }
    }
    ${cleanup.join("\n    ")}
    ${method ? "instance->busy = false;" : ""}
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
    ${call}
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
  const bridges = new Map<string, string>()
  const callbacks = mod.functions.map((fn, i) =>
    renderFunction(binding(fn), i, asyncNames.has(fn.name), bridges),
  )
  const descriptors = mod.functions.flatMap(({ name, member }, i) =>
    member
      ? []
      : [
          `{ .utf8name = "${name}", .method = bj_callback_${i}, .attributes = napi_default_jsproperty },`,
        ],
  )
  const owners = classes(mod)
  const objects = owners.map((owner) => {
    const ctor = mod.functions.findIndex(
      (f) => f.member?.owner === owner && f.member.kind === "new",
    )
    const methods = mod.functions.flatMap(({ member }, i) => {
      if (!member || member.owner !== owner || member.kind === "new" || member.access === "set")
        return []
      if (member.access === "get") {
        const setter = mod.functions.findIndex(
          (f) =>
            f.member?.owner === owner && f.member.name === member.name && f.member.access === "set",
        )
        return [
          `{ .utf8name = "${member.name}", .getter = bj_callback_${i}, .setter = ${setter < 0 ? "NULL" : "bj_callback_" + setter}, .attributes = napi_configurable },`,
        ]
      }
      return [
        `{ .utf8name = "${member.name}", .method = bj_callback_${i}, .attributes = napi_default_method${member.kind === "static" ? " | napi_static" : ""} },`,
      ]
    })
    methods.push(
      '{ .utf8name = "dispose", .method = bj_close, .attributes = napi_default_method },',
      "{ .method = bj_close, .attributes = napi_default_method },",
    )
    return `napi_property_descriptor methods_${owner}[] = {
        ${methods.join("\n        ")}
    };
    if (!bj_define_class(env, exports, "${owner}", &bj_type_${owner}, bj_callback_${ctor}, methods_${owner}, ${methods.length})) return NULL;`
  })
  return `#include "bridge.h"
#include "runtime.h"
#include "json.h"
#include "text.h"
${owners.length ? '#include "class.h"' : ""}
${owners.map((owner) => `static const bj_class bj_type_${owner} = { .drop = bj_drop_${owner} };`).join("\n")}
${asyncNames.size ? '#include "async.h"' : ""}

${bridges.size ? '#include "callback.h"' : ""}
${[...bridges.values()].join("\n\n")}
${callbacks.join("\n\n")}

NAPI_MODULE_INIT() {
    ${
      descriptors.length
        ? `const napi_property_descriptor methods[] = {
        ${descriptors.join("\n        ")}
    };
    if (!bj_ok(env, napi_define_properties(env, exports, ${descriptors.length}, methods))) return NULL;`
        : ""
    }
    ${objects.join("\n    ")}
    return exports;
}
`
}
