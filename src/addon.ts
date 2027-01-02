import {
  binding,
  canBorrowInputs,
  classes,
  constructorOf,
  disposerOf,
  externalElements,
  snapshotElement,
  type Numeric,
  enumKeys,
  groups,
  instancesOf,
  layouts,
  rules,
  shape,
  direct,
  numeric,
  scalarCType,
  type ScalarType,
  type Shape,
  type EnumType,
  type UnionKind,
  type Leaf,
  type Binding,
  type BloodModule,
} from "./types.js"

function strings(values: string[]) {
  return `(const char*[]){${values.map((x) => JSON.stringify(x)).join(", ")}}`
}

// What a call does with an instance, as `bj_use`.
function useOf({ mutable, move }: { mutable?: boolean; move?: boolean }) {
  return move ? "BJ_MOVE" : mutable ? "BJ_CHANGE" : "BJ_READ"
}

// The values of an enum in JavaScript, as the arguments `names`, `numbers` and `count`.
function choices({ variants, numbers }: EnumType) {
  const names = numbers ? "NULL" : strings(variants)
  const values = numbers ? `(const double[]){${numbers.join(", ")}}` : "NULL"
  return `${names}, ${values}, ${variants.length}`
}

function unionKinds(kinds: UnionKind[]) {
  return `(const napi_valuetype[]){${kinds.map((kind) => "napi_" + kind).join(", ")}}`
}

function jsonKind(element: string) {
  return element === "str" ? "BJ_STRINGS" : element === "bool" ? "BJ_BOOLEANS" : "BJ_JSON"
}

function listSpec(value: Shape, settings = ""): string {
  const open = "{ " + settings
  if (value.kind === "tagged") {
    const tag = value.tag ? `.tag = ${JSON.stringify(value.tag)}, ` : ""
    const selector = value.union
      ? ".kinds = " + unionKinds(value.union)
      : tag + ".names = " + strings(value.variants.map((v) => v.name))
    const variants = value.variants.map(({ name, payload, flat }) => {
      const own = flat ? `${tag}.variant = ${JSON.stringify(name)}, ` : ""
      if (payload) return listSpec(payload, own)
      return `{ ${own}.kind = BJ_L_${flat ? "record" : "empty"} }`
    })
    return `${open}.kind = BJ_L_tagged, .count = ${variants.length}, ${selector}, .fields = (const bj_list_spec[]){${variants.join(", ")}} }`
  }
  if (value.kind !== "leaf") {
    const fields = value.fields
      .map((f) => listSpec(f.value, f.fallback && ".fallback = true, "))
      .join(", ")
    const names = strings(value.fields.map((f) => f.name))
    return `${open}.kind = BJ_L_${value.kind}, .count = ${value.fields.length}, .names = ${names}, .fields = (const bj_list_spec[]){${fields}} }`
  }
  if (value.instance) return `${open}.optional = true, .kind = BJ_L_instance }`
  if (value.recursive)
    return `${open}.kind = BJ_L_recursive, .fields = &bj_layout_${value.recursive.layout} }`
  const start = `${open}.optional = ${value.optional}, .kind = BJ_L_`
  const fixed = value.size ? `.fixed = true, .count = ${value.size}, ` : ""
  if (value.date) return start + (value.date === "ns" ? "timestamp }" : "date }")
  if (value.reference) return start + "reference }"
  if (value.view) return start + value.view + " }"
  if (value.encoding) return start + value.encoding + " }"
  if (value.opaque) return start + `opaque, .opaque = BJ_${value.opaque} }`
  if (value.list) {
    const kind = value.collection?.endsWith("Map") ? "map" : value.collection ? "set" : "list"
    return start + `${kind}, ${fixed}.fields = (const bj_list_spec[]){${listSpec(value.list)}} }`
  }
  if (value.enumeration) {
    const { variants, numbers } = value.enumeration
    const values = numbers
      ? `.numbers = (const double[]){${numbers.join(", ")}}`
      : `.names = ${strings(variants)}`
    return start + `enum, .count = ${variants.length}, ${values} }`
  }
  if (value.element) {
    const [type, js, view] = numeric[value.element]
    return (
      start + `array, ${fixed}.view = ${view}, .width = sizeof(${type}), .description = "a ${js}" }`
    )
  }
  if (value.json)
    return start + `json, .json = ${jsonKind(value.json.element)}, .count = ${value.json.depth} }`
  if (value.refined?.expected) {
    const width = `sizeof(${scalarCType(value.type as ScalarType)})`
    return start + `checked, .read = bj_checked_${value.refined.name}, .width = ${width} }`
  }
  return start + value.type + " }"
}

// A value in the encoding of a list element.
function encoding(value: Leaf) {
  return value.encoded ?? ((value.list || value.recursive) && { ...value, optional: false })
}

// Values that convert in one step. `values` is the table of JavaScript values of this call.
function makeValue(
  value: Leaf,
  item: string,
  values: () => string,
  list: (value: Shape) => string,
) {
  const { type, element, enumeration } = value
  const items = encoding(value)
  if (items) return `bj_make_list(env, ${item}, ${list(items)}, ${values()})`
  if (value.opaque) return `bj_make_opaque(env, ${values()}, ${item}, BJ_${value.opaque})`
  if (value.reference) return `bj_reference_value(env, ${item})`
  if (value.date) return `bj_make_date(env, ${item})`
  if (value.json) return `bj_make_json(env, ${item})`
  if (value.view === "Uint8ClampedArray")
    return `bj_make_array(env, ${item}, napi_uint8_clamped_array, 1)`
  if (value.view) return `bj_make_buffer(env, ${item}, ${value.view === "DataView"})`
  if (value.encoding && value.encoding !== "path")
    return `bj_make_units(env, ${item}, ${value.encoding === "utf16"})`
  if (element) {
    const [c, , kind] = numeric[element]
    return `bj_make_array(env, ${item}, ${kind}, sizeof(${c}))`
  }
  if (enumeration) return `bj_make_enum(env, ${item}, ${choices(enumeration)})`
  return `bj_make_${type}(env, ${item})`
}

function readValue(
  value: Leaf,
  source: string,
  path: string,
  target: string,
  values: () => string,
  list: (value: Shape) => string,
) {
  const { type, element, enumeration } = value
  const params = `env, ${source}, "${path}", ${target}`
  const items = encoding(value)
  if (items) return `bj_read_list(${params}, ${list(items)}, ${values()})`
  if (value.opaque) return `bj_read_opaque(${params}, ${values()}, BJ_${value.opaque})`
  if (value.reference) return `bj_read_reference(env, ${source}, ${values()}, ${target})`
  if (value.date) return `bj_read_${value.date === "ns" ? "timestamp" : "date"}(${params})`
  if (value.json)
    return `bj_read_json(${params}, ${jsonKind(value.json.element)}, ${value.json.depth})`
  if (value.encoding === "path") return `bj_read_path(${params})`
  if (value.encoding) return `bj_read_units(${params}, ${value.encoding === "utf16"})`
  if (element) {
    const [c, js, kind] = numeric[element]
    return `bj_read_array(${params}, ${kind}, sizeof(${c}), "a ${js}")`
  }
  if (enumeration) return `bj_read_enum(${params}, ${choices(enumeration)})`
  if (value.refined?.expected) return `bj_checked_${value.refined.name}(${params})`
  return `bj_read_${type}(${params})`
}

// The worker goes on while the request waits for its turn, so the request needs its own arguments.
function copyRequest(symbol: string, params: Leaf[]) {
  const sizes = params.flatMap((p, i) =>
    direct(p) ? [] : [`from->len${i} * sizeof(*from->a${i})`],
  )
  const spans = sizes.map((size) => `BJ_ALIGNED(${size})`)
  const copies = params.flatMap((p, i) =>
    direct(p) ? [] : [`frame->a${i} = bj_copy_bytes(&end, from->a${i}, ${sizes.shift()});`],
  )
  return `
static bj_request *copy_${symbol}(const bj_request *request) {
    ${
      copies.length
        ? `const frame_${symbol} *from = (const frame_${symbol} *)request;
    frame_${symbol} *frame = bj_copy_frame(request, sizeof(*frame), ${spans.join(" + ")});
    if (!frame) return NULL;
    uint8_t *end = (uint8_t *)(frame + 1);
    ${copies.join("\n    ")}
    return &frame->request;`
        : `return bj_copy_frame(request, sizeof(frame_${symbol}), 0);`
    }
}
`
}

function callbackBridge(
  { symbol, params, result, queued }: NonNullable<Leaf["callback"]>,
  list: (value: Shape) => string,
) {
  const args = params.flatMap((p, i) =>
    direct(p)
      ? [`${scalarCType(p.type)} a${i}`]
      : [`const ${p.element ? numeric[p.element][0] : "uint8_t"} *a${i}`, `size_t len${i}`],
  )
  const unit = result.type === "()"
  const bytes = !unit && !direct(result)
  const ret = unit ? "void" : direct(result) ? scalarCType(result.type) : "uint64_t"
  const table = () => "cb->values"
  const values = params.map((p, i) => {
    const view = `(bj_bytes){.data = (void *)frame->a${i}, .len = frame->len${i}}`
    return makeValue(p, direct(p) ? `frame->a${i}` : view, table, list)
  })
  const target = bytes ? "&cb->reply" : "&frame->result"
  const consume = unit ? "true" : readValue(result, "out", "callback result", target, table, list)
  const invoke = `bj_invoke(cb, ${params.length}, ${params.length ? "argv" : "NULL"}, &out)`
  return `typedef struct {
    bj_request request;
    ${args.map((a) => a + ";").join("\n    ")}
    ${unit || bytes ? "" : ret + " result;"}
} frame_${symbol};

static bool consume_${symbol}(bj_request *request, napi_value out) {
    ${
      unit
        ? "(void)request; (void)out;"
        : `bj_callback *cb = request->callback;
    napi_env env = cb->env;`
    }
    ${unit || bytes ? "" : `frame_${symbol} *frame = (frame_${symbol} *)request;`}
    return ${consume};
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
${queued ? copyRequest(symbol, params) : ""}
${ret} bj_${symbol}(${["uint64_t ctx", ...args].join(", ")}) {
    bj_callback *cb = (bj_callback *)(uintptr_t)ctx;
    frame_${symbol} frame = {
        .request = { .callback = cb, .invoke = deliver_${symbol}, .consume = consume_${symbol}${queued ? `, .copy = copy_${symbol}` : ""} },
        ${params.map((p, i) => `.a${i} = a${i},` + (direct(p) ? "" : ` .len${i} = len${i},`)).join("\n        ")}
    };
    bj_call_back(cb, &frame.request);
    ${unit ? "" : bytes ? "return cb->reply.len;" : "return frame.result;"}
}`
}

function renderFunction(
  fn: Binding,
  index: number,
  async: boolean,
  bridges: Map<string, string>,
  lists: Map<string, string>,
  snapshots: Set<Numeric>,
): string {
  function list(value: Shape) {
    const spec = listSpec(value)
    if (!lists.has(spec)) lists.set(spec, "bj_list_" + lists.size)
    return "&" + lists.get(spec)
  }
  const canBorrow = canBorrowInputs(fn, async)
  const borrowed: string[] = []
  const prefix = async ? "call->" : ""
  const fields: string[] = []
  const handles: string[] = []
  const offset = fn.member?.external && fn.member.kind === "method" ? 1 : 0
  const count = fn.params.length + offset
  const required = fn.params.findLastIndex((p) => !p.fallback) + 1 + offset
  const iterator = fn.member?.iterator
  const checks = [
    iterator && !async
      ? "bj_step_args(env, info, argv)"
      : async
        ? `bj_async_args(env, info, ${required}, ${count}, argv)`
        : required < count
          ? `bj_args_between(env, info, ${required}, ${count}, argv)`
          : `bj_args(env, info, ${count}, argv)`,
  ]
  const args: string[] = []
  // What a callback has thrown, if Blood passes it on.
  const exception = fn.faults?.includes("thrown") && (async ? "call->task.channel" : "exception")
  if (exception && !async) fields.push("napi_value exception = NULL;")
  const owner = fn.member?.owner
  const ctor = fn.member?.kind === "new"
  const method = fn.member?.kind === "method"
  const cleanup: string[] = []
  const instances = fn.params.filter(({ value }) => value.kind === "leaf" && value.instance)
  const holds = instances.length + (method ? 1 : 0)
  const held = prefix + "held"
  if (holds) fields.push(`bj_hold held[${holds + 1}]${async ? "" : " = {0}"};`)
  const stores = new Map((fn.stores ?? []).map((name) => [name, field("uint64_t", "0")]))
  for (const [name, store] of stores) {
    checks.push(`bj_store(env, &bj_type_${name}, &${store})`)
    args.push(store)
  }
  if (method) {
    checks.unshift(`bj_hold_receiver(env, info, ${useOf(fn.member!)}, ${held})`)
    args.push(held + "[0].instance->handle")
  }
  let localStrings = 0
  let captureView = false
  let opaque = false
  function table() {
    opaque = true
    return async ? "&call->task.values" : "&values"
  }
  function field(type: string, initial = "{0}") {
    const id = "v" + fields.length
    fields.push(`${type} ${id}${async ? "" : " = " + initial};`)
    return prefix + id
  }
  function property(source: string, key: string, path: string, fallback = false) {
    const handle = "prop" + handles.length
    handles.push(handle)
    const read = fallback ? "bj_find" : "bj_get"
    checks.push(`${read}(env, ${source}, "${key}", "${path}.${key}", &${handle})`)
    return handle
  }
  // Read a value only if JavaScript passed it.
  function given(value: Shape, source: string, path: string) {
    const present = field("bool")
    checks.push(`bj_given(env, ${source}, &${present})`)
    // A missing instance has no handle, which already tells Blood enough.
    if (value.kind !== "leaf" || !value.instance) args.push(present)
    const start = checks.length
    input(value, source, path)
    checks.push(`(!${present} || (${checks.splice(start).join(" && ")}))`)
  }
  const sliceResult =
    fn.externalElement && fn.result.kind === "leaf" && !fn.result.owned
      ? field("bj_slice", fn.eager ? "{ .eager = true }" : "{0}")
      : undefined
  const slices: { range: string; mutable: boolean }[] = []
  function input(value: Shape, source: string, path: string, mutable = false) {
    if (value.kind === "tagged") {
      const ref = field("uint32_t")
      args.push(ref)
      if (value.union) {
        checks.push(
          `bj_read_union(env, ${source}, "${path}", &${ref}, ${unionKinds(value.union)}, ${value.variants.length})`,
        )
      } else {
        checks.push(`bj_group(env, ${source}, "${path}", -1)`)
        const key = value.tag ?? "tag"
        const tag = property(source, key, path)
        const names = strings(value.variants.map((v) => v.name))
        checks.push(
          `bj_read_enum(env, ${tag}, "${path}.${key}", &${ref}, ${names}, NULL, ${value.variants.length})`,
        )
      }
      for (const [i, arm] of value.variants.entries()) {
        const start = checks.length
        if (value.union || arm.flat) {
          if (!arm.payload) continue
          input(arm.payload, source, path)
        } else if (arm.payload) input(arm.payload, property(source, "value", path), path + ".value")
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
      for (const { name, value: child, fallback } of value.fields) {
        const item = property(source, name, path, fallback)
        if (fallback) given(child, item, path + "." + name)
        else input(child, item, path + "." + name)
      }
      return
    }
    const { type, element } = value
    if (value.callback) {
      const { symbol, params, awaited, queued, caught, result } = value.callback
      const ref = field("bj_callback")
      if (!exception && !caught) borrowed.push(ref + ".failed")
      if (caught || result.type === "str" || result.type === "array")
        cleanup.push(`free(${ref}.reply.data);`)
      // Functions share the code for a callback, and only some of them have a queue.
      if (queued || !bridges.has(symbol)) bridges.set(symbol, callbackBridge(value.callback, list))
      checks.push(
        async
          ? `bj_worker_callback(env, ${source}, "${path}", &${ref}, &call->task.channel, ${!!awaited}, ${queued ? "bj_post" : "bj_send"})`
          : `bj_read_callback(env, ${source}, "${path}", &${ref})`,
      )
      if (caught) checks.push(`(${ref}.caught = true)`)
      else if (exception && !async) checks.push(`((${ref}.exception = &${exception}), true)`)
      if ([...params, result].some((v) => v.encoded || v.opaque || v.reference))
        checks.push(`((${ref}.values = ${table()}), true)`)
      args.push(`(uint64_t)(uintptr_t)&${ref}`)
      return
    }
    if (value.instance) {
      const { name, external, optional } = value.instance
      const ref = field("uint64_t")
      const expected = `${external ? "a handle from" : "an instance of"} ${name}`
      let read = `bj_read_instance(env, ${source}, "${path}", "${expected}", &bj_type_${name}, ${useOf(value.instance)}, ${held}, &${ref})`
      if (optional) {
        const present = field("bool")
        checks.push(`bj_present(env, ${source}, &${present})`)
        read = `(!${present} || ${read})`
      }
      checks.push(read)
      args.push(ref)
      return
    }
    if (type === "()") throw new TypeError("A unit parameter has no runtime value.")
    const bytes = type === "str" || type === "array"
    const ref = field(bytes ? "bj_bytes" : scalarCType(type))
    const snapshot = !canBorrow && snapshotElement(value)
    const params = `env, ${source}, "${path}", &${snapshot ? "view" : ref}`
    let check = readValue(value, source, path, "&" + ref, table, list)
    // Capture the view before another argument can reenter JavaScript.
    const borrow = canBorrow && element
    const privateSlice =
      !canBorrow && sliceResult && element === fn.externalElement && !value.owned && !value.encoding
    if (mutable && !borrow) throw new TypeError("Mutable slices require a synchronous borrow.")
    // Bound local UTF-8 storage even for signatures with many strings.
    const local = canBorrow && type === "str" && !value.optional && localStrings < 2
    if (local) {
      localStrings++
      fields.push(`char ${ref}_utf8[BJ_LOCAL_STR_CAPACITY];`)
      check = `bj_read_local_str(${params}, ${ref}_utf8)`
    }
    if (element && !value.encoding) {
      const reader = borrow || snapshot || privateSlice ? "borrow" : "read"
      const [c, js, kind] = numeric[element]
      if (value.view === "ArrayBuffer" || value.view === "DataView")
        check = `bj_borrow_buffer(${params}, ${value.view === "DataView"})`
      else if (value.view === "Uint8ClampedArray")
        check = `bj_${reader}_array(${params}, napi_uint8_clamped_array, 1, "a Uint8ClampedArray")`
      else check = `bj_${reader}_array(${params}, ${kind}, sizeof(${c}), "a ${js}")`
      if (value.size)
        check = `(${check} && bj_sized(env, ${ref}.len, ${value.size}, "${path}", "a ${js}"))`
      if (privateSlice) {
        const input = field("bj_slice")
        check = `(${check} && bj_capture_slice(env, &${ref}, sizeof(${c}), &${input}, &${sliceResult}))`
        cleanup.push(`bj_release_vector(&${input}.storage, bj_finalize_slice);`)
      }
    }
    let handle: string | undefined
    if (snapshot) {
      captureView = true
      snapshots.add(snapshot)
      handle = field("uint64_t")
      check = `(${check} && bj_capture_${snapshot}(env, view, &${ref}, &${handle}))`
      cleanup.push(`if (${handle}) bj_vector_drop_${snapshot}(${handle});`)
    }
    if (value.optional) {
      const present = field("bool")
      checks.push(`bj_present(env, ${source}, &${present})`)
      check = `(!${present} || ${check})`
      args.push(present)
    }
    checks.push(check)
    if (borrow) {
      const range = `${ref}, sizeof(${numeric[element][0]})`
      for (const other of slices)
        if (mutable || other.mutable)
          checks.push(`bj_disjoint(env, ${other.range}, ${range}, "${path}")`)
      slices.push({ range, mutable })
    }
    if (bytes) {
      if (local) cleanup.push(`if (${ref}.data != ${ref}_utf8) free(${ref}.data);`)
      else if (!borrow && !privateSlice) cleanup.push(`free(${ref}.data);`)
      args.push(ref + ".data", ref + ".len")
      if (handle) args.push("&" + handle)
    } else args.push(ref)
  }
  for (const [i, { name, value, mutable, fallback }] of fn.params.entries()) {
    const source = `argv[${i + offset}]`
    if (fallback) given(value, source, name)
    else input(value, source, name, mutable)
  }
  let directResult = ""
  function slot(bytes: boolean) {
    const ref = field("bj_slot")
    args.push(`(uint64_t)(uintptr_t)&${ref}`)
    if (bytes) cleanup.push(`free(${ref}.bytes.data);`)
    return ref
  }
  // Name the variant of a tagged value and convert its data.
  function tagged({ variants }: Extract<Shape, { kind: "tagged" }>) {
    const tag = slot(false) + ".u32"
    const names = strings(variants.map((v) => v.name))
    const flags = variants.map((v) => v.payload !== null)
    const selected = variants
      .map((v, i) => (v.payload ? `${tag} == ${i} ? ${output(v.payload)} : ` : ""))
      .join("")
    return `${tag}, ${names}, ${flags.length}, (const bool[]){${flags.join(", ")}}, ${selected}NULL`
  }
  function output(value: Shape, root = false): string {
    if (value.kind === "tagged") {
      if (value.union) {
        const tag = slot(false) + ".u32"
        const selected = value.variants
          .map(
            (v, i) => `${tag} == ${i} ? ${v.payload ? output(v.payload) : "bj_make_null(env)"} : `,
          )
          .join("")
        return selected + "bj_bad_variant(env)"
      }
      if (value.tag) {
        const index = slot(false) + ".u32"
        const names = strings(value.variants.map((v) => v.name))
        const name = `bj_make_enum(env, ${index}, ${names}, NULL, ${value.variants.length})`
        const selected = value.variants.map(({ payload, flat }, i) => {
          let fields = payload ? [{ name: "value", value: payload }] : []
          if (flat && payload?.kind === "record") fields = payload.fields
          const keys = strings([value.tag!, ...fields.map((f) => f.name)])
          const values = [name, ...fields.map((f) => output(f.value))]
          return `${index} == ${i} ? bj_group_result(env, false, ${values.length}, ${keys}, (napi_value[]){${values.join(", ")}}) : `
        })
        return selected.join("") + "bj_bad_variant(env)"
      }
      return `bj_tagged_result(env, ${tagged(value)})`
    }
    if (value.kind !== "leaf") {
      const values = value.fields.map((f) => output(f.value))
      const keys = strings(value.fields.map((f) => f.name))
      return `bj_group_result(env, ${value.kind === "tuple"}, ${values.length}, ${keys}, (napi_value[]){${values.join(", ")}})`
    }
    const { type, element } = value
    if (type === "()") return "bj_make_void(env)"
    if (root && fn.externalElement) {
      const [c, , kind] = numeric[fn.externalElement]
      const finalize = value.owned ? "bj_finalize_" + fn.externalElement : "bj_finalize_slice"
      const context = sliceResult ?? field("bj_vector")
      const ref = sliceResult ? sliceResult + ".storage" : context
      if (value.owned) directResult = ref + ".owner"
      args.push(`(uint64_t)(uintptr_t)&${context}`)
      cleanup.push(`bj_release_vector(&${ref}, ${finalize});`)
      return `bj_vector_result(env, &${ref}, ${kind}, sizeof(${c}), ${finalize})`
    }
    // The outer Blood wrapper writes a synchronous result before releasing the source vector.
    if (root && !async && element && !value.encoding) {
      const target =
        value.view === "ArrayBuffer"
          ? "BJ_OUTPUT_BUFFER"
          : value.view === "DataView"
            ? "BJ_OUTPUT_VIEW"
            : "BJ_OUTPUT_ARRAY"
      const kind =
        value.view === "Uint8ClampedArray" ? "napi_uint8_clamped_array" : numeric[element][2]
      const ref = field(
        "bj_slot",
        `{ .destination = ${target}, .js = { .env = env, .kind = ${kind} } }`,
      )
      args.push(`(uint64_t)(uintptr_t)&${ref}`)
      const result = ref + ".js.result"
      return value.optional ? `${ref}.missing ? bj_make_null(env) : ${result}` : result
    }
    const bytes = type === "str" || type === "array"
    const simple = root && direct(value)
    const ref = simple ? field(scalarCType(value.type)) : slot(bytes)
    if (simple) directResult = ref
    const item = simple ? ref : ref + "." + (bytes ? "bytes" : type === "bool" ? "flag" : type)
    let result
    if (value.owning) {
      const owned = field("bj_instances")
      args.push(`(uint64_t)(uintptr_t)&${owned}.slot`)
      cleanup.push(`bj_clear_instances(&${owned}, bj_types);`)
      const spec = list({ ...value, optional: false })
      result = `bj_make_owning_list(env, ${item}, ${spec}, ${table()}, &${owned}, bj_types)`
    } else if (value.instance) {
      const { name, optional } = value.instance
      const args = `&${item}, &bj_type_${name}`
      result = ctor ? `bj_attach(env, receiver, ${args})` : `bj_make_instance(env, ${args})`
      if (optional) result = `!${item} ? bj_make_null(env) : ${result}`
      // Drop state that no instance took.
      cleanup.push(`if (${item}) bj_drop_${name}(${stores.get(name)}, ${item});`)
    } else result = makeValue(value, item, table, list)
    return value.optional ? `${ref}.missing ? bj_make_null(env) : ${result}` : result
  }
  // The object that JavaScript called the method on. A worker keeps it until the call ends.
  function self() {
    if (!async) return "bj_self(env, info)"
    const slot = field("uint64_t")
    checks.push(`bj_retain(env, ${table()}, bj_self(env, info), &${slot})`)
    return `bj_lookup(env, ${table()}, ${slot})`
  }
  let convert = fn.member?.chain ? self() : output(fn.result, true)
  if (iterator) convert = `bj_step_result(env, ${convert})`
  if (fn.error) {
    const error = slot(true)
    const faults = fn.faults ?? [null]
    const which = faults.length > 1 ? slot(false) + ".u32" : ""
    const thrown = faults.map((fault) => {
      if (fault === "thrown") return `bj_rethrow${async ? "_from" : ""}(env, ${exception})`
      if (fault?.kind === "tagged") {
        const classes = fault.variants.some((v) => v.error)
          ? strings(fault.variants.map((v) => v.error ?? "Error"))
          : "NULL"
        return `bj_throw_fault(env, ${error}.bytes, ${tagged(fault)}, ${classes})`
      }
      if (fault?.kind !== "record") return `bj_throw_result(env, ${error}.bytes)`
      const keys = strings(fault.fields.map((f) => f.name))
      const values = fault.fields.map((f) => output(f.value))
      return `bj_throw_system(env, ${error}.bytes, ${values.length}, ${keys}, (napi_value[]){${values.join(", ")}})`
    })
    const chosen = thrown.reduceRight((rest, call, i) => `(${which} == ${i} ? ${call} : ${rest})`)
    convert = `${error}.missing ? ${chosen} : ${convert}`
  }
  const moves = !!fn.member?.move || instances.some((p) => p.move)
  let after = moves && !async ? "bj_retire_held(held, BJ_MOVE);\n            " : ""
  if (fn.requires) {
    const broken = slot(false) + ".u32"
    convert = `${broken} ? bj_throw_requires(env, ${strings(fn.requires)}[${broken} - 1]) : ${convert}`
    if (moves) after = async ? `if (${broken}) bj_keep_held(${held});` : `if (!${broken}) ${after}`
  }
  const invoke = `${directResult ? directResult + " = " : ""}bj_fn_${index}(${args.join(", ")});`
  const argv = `napi_value argv[${count + 1}]${handles.length ? ", " + handles.join(", ") : ""};`
  if (async) checks.push(`bj_watch(env, argv[${count}], &call->task.cancel)`)
  const read = checks.join(" &&\n        ")
  const id = `bj_call_${index}`
  const callback = `static napi_value bj_callback_${index}(napi_env env, napi_callback_info info)`

  if (!async) {
    if (opaque) {
      fields.push("bj_values values = {0};")
      cleanup.push("bj_clear_values(env, &values);")
    }
    const retire = holds ? "bj_retire_held(held, BJ_READ);" : ""
    return `${callback} {
    ${argv}
    ${fields.join("\n    ")}
    ${captureView ? "bj_bytes view;" : ""}
    napi_value value = NULL;
    ${ctor ? "napi_value receiver;" : ""}
    ${ctor ? `bool empty = false; if (!bj_new_target(env, info, &receiver, &bj_type_${owner}, &empty)) return NULL; if (empty) return receiver;` : ""}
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
            ${exception ? "if (exception) bj_rethrow(env, exception);\n            else " : ""}napi_throw_error(env, "ERR_BLOOD_TRAP", blood_last_trap_msg());
            ${retire}
        } else {
            ${after}value = ${convert};
        }
    }
    ${cleanup.join("\n    ")}
    ${holds ? "bj_finish(held);" : ""}
    return value;
}`
  }

  const call = `${id} *call = data;`
  const release = cleanup.length
    ? `static void ${id}_release(napi_env env, void *data) {
    (void)env;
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
    ${fn.eager && sliceResult ? `${sliceResult}.eager = true;\n    ` : ""}${holds ? "call->task.held = call->held;\n    " : ""}${argv}
    ${captureView ? "bj_bytes view;" : ""}
    return ${read};
}

static void ${id}_run(void *data) {
    ${fields.length ? call : "(void)data;"}
    ${[invoke, after].filter(Boolean).join("\n    ")}
}

static napi_value ${id}_value(napi_env env, void *data) {
    ${convert === "bj_make_void(env)" ? "(void)data;" : call}
    return ${convert};
}

${release}

${callback} {
    return bj_schedule(env, info, "blood:${fn.name}", sizeof(${id}),
                       ${id}_read, ${id}_run, ${id}_value, ${release ? id + "_release" : "NULL"});
}`
}

export function renderAddon(
  mod: BloodModule,
  asyncNames: ReadonlySet<string>,
  mode: "addon" | "imports" = "addon",
): string {
  const bridges = new Map<string, string>()
  const lists = new Map<string, string>()
  const snapshots = new Set<Numeric>()
  const callbacks = mod.functions.map((fn, i) =>
    renderFunction(binding(fn), i, asyncNames.has(fn.name), bridges, lists, snapshots),
  )
  // The Windows compiler needs Blood's imports at link time, before it emits bridge.h.
  const imports = [...bridges.values()].join("\n\n")
  const vectors = [...externalElements(mod, "vector")].map(
    (element) => `BJ_VECTOR(${element}, ${numeric[element][0]})`,
  )
  const slices = [...externalElements(mod, "slice")].map(
    (element) => `BJ_SLICE(${element}, ${numeric[element][0]})`,
  )
  const external = [
    ...(vectors.length ? ['#include "vector.h"', ...vectors] : []),
    ...(mod.functions.some((fn) => fn.eager) ? ["#define BJ_EAGER_SLICES"] : []),
    ...(slices.length ? ['#include "snapshot.h"', ...slices] : []),
  ].join("\n")
  const recursive = Object.entries(layouts(mod))
  const refined = rules(mod)
  const checks = refined.map((type) => {
    const { expected } = (shape(type, true) as Leaf).refined!
    return `BJ_RULE(${type.name}, ${scalarCType(type.base)}, ${type.base}, ${JSON.stringify(expected)})`
  })
  const encodings = [
    ...checks,
    ...(mod.references ? ['#include "reference.h"'] : []),
    ...(lists.size ? ['#include "lists.h"'] : []),
    // These can refer to each other, so declare all of them first.
    ...recursive.map(([name]) => `static const bj_list_spec bj_layout_${name};`),
    ...recursive.map(
      ([name, value]) => `static const bj_list_spec bj_layout_${name} = ${listSpec(value)};`,
    ),
    ...Array.from(lists, ([spec, name]) => `static const bj_list_spec ${name} = ${spec};`),
  ].join("\n")
  if (mode === "imports")
    return `#include "runtime.h"
#include "opaque.h"
${refined.map(({ name, base }) => `bool bj_rule_${name}(${scalarCType(base)} value);`).join("\n")}
${encodings}
#include "callback.h"
${external ? "#define BJ_IMPORTS_ONLY\n" + external : ""}
${imports}
`
  const property = (name: string, i: number, attributes = "napi_default_jsproperty") =>
    `{ .utf8name = "${name}", .method = bj_callback_${i}, .attributes = ${attributes} },`
  const held = groups(mod)
  const descriptors = mod.functions.flatMap(({ name, member, constant }, i) =>
    member || constant || held.has(name.split(".")[0]!) ? [] : [property(name, i)],
  )
  if (mod.references)
    for (const op of ["create", "get", "dispose"])
      descriptors.push(
        `{ .utf8name = "${op}Reference", .method = bj_${op}_reference, .attributes = napi_default_jsproperty },`,
      )
  const constants = mod.functions.flatMap(({ name, constant }, i) =>
    constant
      ? [`if (!bj_export_constant(env, exports, "${name}", bj_callback_${i})) return NULL;`]
      : [],
  )
  const owners = classes(mod)
  const returned = new Set(
    mod.functions.flatMap(({ member, result }) =>
      member?.kind === "new" ? [] : instancesOf(result).map((type) => type.name),
    ),
  )
  const classTypes = owners.map((type, index) => {
    const { name, external } = type
    const step = mod.functions.find((fn) => fn.member?.owner === name && fn.member.iterator)
    const symbol = step && (asyncNames.has(step.name) ? "asyncIterator" : "iterator")
    const closing = disposerOf(mod, type)
    const dispose = closing < 0 ? "" : "bj_callback_" + closing
    const declared =
      dispose && `static napi_value ${dispose}(napi_env env, napi_callback_info info);\n`
    return `${declared}static const bj_class bj_type_${name} = { .open = bj_store_${name}, .drop = bj_drop_${name}${dispose && `, .dispose = ${dispose}`}, .external = ${!!external}, .factories = ${!external && returned.has(name)}, .index = ${index}${symbol ? `, .iterator = "${symbol}"` : ""} };`
  })
  const objects = owners.map((type) => {
    const { name: owner, external } = type
    const ctor = constructorOf(mod, type)
    const create = ctor < 0 ? "bj_no_constructor" : "bj_callback_" + ctor
    const methods = mod.functions.flatMap(({ member }, i) => {
      if (!member || member.owner !== owner || member.kind === "new" || member.access === "set")
        return []
      // The method for `dispose()` calls this one, unless the instance has ended already.
      if (member.dispose) return []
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
        `{ .utf8name = "${member.name}", .method = bj_callback_${i}, .attributes = napi_default_method${member.kind === "static" && !member.external ? " | napi_static" : ""} },`,
      ]
    })
    methods.push(
      '{ .utf8name = "dispose", .method = bj_close, .attributes = napi_default_method },',
    )
    if (!external) methods.push("{ .method = bj_close, .attributes = napi_default_method },")
    return `napi_property_descriptor methods_${owner}[] = {
        ${methods.join("\n        ")}
    };
    if (!bj_define_class(env, exports, "${owner}", &bj_type_${owner}, ${create}, methods_${owner}, ${methods.length})) return NULL;`
  })
  if (owners.length) {
    classTypes.push(
      `static const bj_class *const bj_types[] = {${owners.map(({ name }) => "&bj_type_" + name).join(", ")}};`,
    )
    objects.unshift(`if (!bj_open_classes(env, bj_types, ${owners.length})) return NULL;`)
  }
  // Loops over the object of an enum only see its variants.
  const enumNames = new Set(mod.enums?.map((type) => type.name))
  for (const [owner, functions] of held) {
    const attributes = enumNames.has(owner) ? "napi_default" : undefined
    objects.push(`const napi_property_descriptor functions_${owner}[] = {
        ${functions.map(({ key, index }) => property(key, index, attributes)).join("\n        ")}
    };`)
    if (!enumNames.has(owner))
      objects.push(
        `if (!bj_export_object(env, exports, "${owner}", functions_${owner}, ${functions.length})) return NULL;`,
      )
  }
  const enums = (mod.enums ?? []).map((type) => {
    const functions = held.get(type.name)
    const extra = functions ? `functions_${type.name}, ${functions.length}` : "NULL, 0"
    return `if (!bj_export_enum(env, exports, "${type.name}", ${strings(enumKeys(type))}, ${choices(type)}, ${extra})) return NULL;`
  })
  return `#include "bridge.h"
#include "runtime.h"
#include "json.h"
#include "opaque.h"
#include "text.h"
${external}
${owners.length ? '#include "class.h"' : ""}
${classTypes.join("\n")}
${encodings}
${asyncNames.size ? '#include "async.h"' : ""}
${Array.from(snapshots, (element) => `BJ_CAPTURE(${element}, ${numeric[element][0]})`).join("\n")}

${bridges.size ? '#include "callback.h"' : ""}
${imports}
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
    ${[...objects, ...constants].join("\n    ")}
    ${enums.join("\n    ")}
    return exports;
}
`
}
