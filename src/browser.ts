import type { Binding, ClassType, Leaf, Numeric, OpaqueType, Shape } from "./types.js"

type Scalar = number | bigint
interface Runtime {
  [key: `bj_store_${string}`]: () => bigint
  [key: `bj_drop_${string}`]: (store: bigint, handle: bigint) => number
  memory: WebAssembly.Memory
  blood_alloc(length: number, alignment: number): number
  blood_free(pointer: number, length: number): void
  __wasm_call_ctors?(): void
  [key: `bj_rule_${string}`]: (value: Scalar) => number
  [key: `bj_fn_${number}`]: (...args: Scalar[]) => Scalar | void
}

const views = {
  i8: Int8Array,
  u8: Uint8Array,
  i16: Int16Array,
  u16: Uint16Array,
  i32: Int32Array,
  u32: Uint32Array,
  i64: BigInt64Array,
  u64: BigUint64Array,
  f32: Float32Array,
  f64: Float64Array,
} satisfies Record<Numeric, unknown>

function error(code: string, cause?: unknown): Error {
  const message =
    code === "ERR_BLOOD_TRAP"
      ? "Blood trapped in WebAssembly. Call instantiate(bytes) to start a new instance."
      : "This WebAssembly instance is closed. Call instantiate(bytes) again."
  return Object.assign(new Error(message, { cause }), { code })
}

function invalid(path: string, expected: string, range = false): never {
  const message = `Pass ${expected} for argument \`${path}\`.`
  if (range) throw Object.assign(new RangeError(message), { code: "ERR_OUT_OF_RANGE" })
  throw Object.assign(new TypeError(message), { code: "ERR_INVALID_ARG_TYPE" })
}

// An array such as `[f64; 3]` has the same length in every call.
function sized(length: number, size: number | undefined, name: string, kind: string) {
  if (size && length !== size)
    invalid(name, `${kind} with ${size} element${size === 1 ? "" : "s"}`, true)
}

type Bytes = { data: Uint8Array; length: number; mutable?: boolean }
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype)
function viewBytes(
  value: unknown,
  name: string,
  kind: Numeric | "Uint8ClampedArray",
  size?: number,
): Bytes {
  const ctor = kind === "Uint8ClampedArray" ? Uint8ClampedArray : views[kind]
  // A view can shadow its offsets or borrow another typed array's prototype.
  if (
    !ArrayBuffer.isView(value) ||
    Reflect.get(typedArrayPrototype, Symbol.toStringTag, value) !== ctor.name
  )
    invalid(name, "a " + ctor.name)
  const buffer = Reflect.get(typedArrayPrototype, "buffer", value)
  const offset = Reflect.get(typedArrayPrototype, "byteOffset", value)
  const length = Reflect.get(typedArrayPrototype, "length", value)
  let data: Uint8Array
  try {
    Reflect.get(ArrayBuffer.prototype, "byteLength", buffer)
    data = new Uint8Array(buffer, offset, length * ctor.BYTES_PER_ELEMENT)
  } catch {
    invalid(name, "an attached, unshared " + ctor.name)
  }
  sized(length, size, name, "a " + ctor.name)
  return { data, length }
}

function copyBuffer(value: unknown, name: string, kind: "ArrayBuffer" | "DataView"): Bytes {
  let view: Uint8Array
  try {
    const proto = DataView.prototype
    const buffer = kind === "DataView" ? Reflect.get(proto, "buffer", value) : value
    // The intrinsic brand check rejects SharedArrayBuffer and lookalikes, including across realms.
    const size = Reflect.get(ArrayBuffer.prototype, "byteLength", buffer)
    const offset = kind === "DataView" ? Reflect.get(proto, "byteOffset", value) : 0
    const length = kind === "DataView" ? Reflect.get(proto, "byteLength", value) : size
    view = new Uint8Array(buffer as ArrayBuffer, offset, length)
  } catch {
    invalid(name, "an attached, unshared " + kind)
  }
  return { data: view.slice(), length: view.length }
}

function copyInput(
  value: unknown,
  name: string,
  kind: Numeric | "str" | "Uint8ClampedArray",
  size?: number,
): Bytes {
  if (kind === "str") {
    if (typeof value !== "string") invalid(name, "a string")
    const data = new TextEncoder().encode(value)
    return { data, length: data.length }
  }
  const { data, length } = viewBytes(value, name, kind, size)
  return { data: data.slice(), length }
}

type Input = Scalar | Bytes
// Inactive payloads still occupy their fixed positions in the WebAssembly signature.
function empty(spec: Shape, args: Input[]) {
  if (spec.kind === "tagged") {
    args.push(0)
    for (const arm of spec.variants) if (arm.payload) empty(arm.payload, args)
  } else if (spec.kind !== "leaf") {
    for (const field of spec.fields) {
      if (field.fallback) args.push(0)
      empty(field.value, args)
    }
  } else {
    if (spec.optional) args.push(0)
    if (spec.type === "str" || spec.type === "array") args.push(0, 0)
    else args.push(spec.type === "u64" || spec.type === "i64" ? 0n : 0)
  }
}

function referenceError(): never {
  throw Object.assign(new TypeError("Pass a live JSReference from this instance."), {
    code: "ERR_BLOOD_REFERENCE",
  })
}

function createReferences() {
  const records = new WeakMap<object, { slot: bigint; value: unknown }>()
  const live = new Map<bigint, WeakRef<object>>()
  const cleanup = new FinalizationRegistry<bigint>((slot) => live.delete(slot))

  function read(handle: unknown, disposed = false) {
    const record = records.get(handle as object)
    if (!record || (!disposed && !live.has(record.slot))) referenceError()
    return record
  }
  function check(count: number) {
    if (count !== 1)
      throw Object.assign(new TypeError(`Expected 1 argument, received ${count}.`), {
        code: "ERR_INVALID_ARG_COUNT",
      })
  }
  return {
    methods: {
      createReference(value: unknown) {
        check(arguments.length)
        const handle: object = Object.freeze(Object.create(null))
        const slot = nextSlot++
        records.set(handle, { slot, value })
        live.set(slot, new WeakRef(handle))
        cleanup.register(handle, slot, handle)
        return handle
      },
      getReference(handle: object) {
        check(arguments.length)
        return read(handle).value
      },
      disposeReference(handle: object) {
        check(arguments.length)
        const record = read(handle, true)
        record.value = undefined
        live.delete(record.slot)
        cleanup.unregister(handle)
      },
    },
    read,
    resolve(slot: bigint) {
      return live.get(BigInt.asUintN(64, slot))?.deref() ?? referenceError()
    },
  }
}

// What the conversions of one call share.
interface Handles {
  values?: Map<bigint, unknown>
  references?: ReturnType<typeof createReferences>
  layouts: Layouts
  // Ask Blood whether a value satisfies the rule of its type.
  allows(type: string, value: Scalar): boolean
}
type Layouts = Record<string, Shape>
// How many objects and arrays can be around a value whose type contains itself.
const maxLevels = 512
const currentGlobal = globalThis
const slotTypes: Record<OpaqueType, [string, (value: unknown) => boolean]> = {
  JSValue: ["a JavaScript value", () => true],
  JSSymbol: ["a symbol", (value) => typeof value === "symbol"],
  JSBigInt: ["a bigint", (value) => typeof value === "bigint"],
  JSObject: [
    "an object or function",
    (value) => (value !== null && typeof value === "object") || typeof value === "function",
  ],
  JSGlobal: ["the current globalThis", (value) => value === currentGlobal],
  JSNull: ["null", (value) => value === null],
  JSUndefined: ["undefined", (value) => value === undefined],
}
function checkOpaque(value: unknown, kind: OpaqueType, path?: string) {
  if (kind === "JSValue") return
  const [expected, accepts] = slotTypes[kind]
  if (accepts(value)) return
  if (path) invalid(path, expected)
  throw Object.assign(
    new Error(
      `Blood returned the wrong JavaScript value. Return ${expected} from this invocation.`,
    ),
    {
      code: "ERR_BLOOD_VALUE",
    },
  )
}
let nextSlot = 1n
function retain(
  refs: Handles,
  value: unknown,
  kind: OpaqueType = "JSValue",
  path = "callback result",
) {
  checkOpaque(value, kind, path)
  const slot = nextSlot++
  refs.values ??= new Map()
  refs.values.set(slot, value)
  return slot
}
function lookup(refs: Handles, raw: bigint, kind: OpaqueType = "JSValue") {
  const slot = BigInt.asUintN(64, raw)
  if (!refs.values?.has(slot))
    throw Object.assign(new Error("Invalid JSValue. Use a value from the current invocation."), {
      code: "ERR_BLOOD_VALUE",
    })
  const value = refs.values.get(slot)
  checkOpaque(value, kind)
  return value
}
function encodeJson(value: unknown, kind: NonNullable<Leaf["json"]>, name: string) {
  const items = kind.element === "bool" ? "boolean" : kind.element === "str" ? "string" : undefined
  if (kind.depth && !Array.isArray(value)) invalid(name, "an array")
  const text = JSON.stringify(value, (key, part: unknown) => {
    if (items && kind.depth === 1) {
      if (key === "" ? !Array.isArray(part) : typeof part !== items)
        invalid(name, "an array of " + items + "s")
    } else if (
      part !== null &&
      typeof part !== "string" &&
      typeof part !== "boolean" &&
      !(typeof part === "number" && Number.isFinite(part)) &&
      !(
        typeof part === "object" &&
        (Array.isArray(part) ||
          Object.getPrototypeOf(part) === null ||
          Object.getPrototypeOf(part) === Object.prototype)
      )
    ) {
      invalid(name, "a JSON value with finite numbers")
    }
    return part
  })
  function check(row: unknown, depth: number): void {
    if (!Array.isArray(row)) return invalid(name, "an array matching " + kind.type)
    if (depth === 1 && !items) return
    for (const item of row) {
      if (depth > 1) check(item, depth - 1)
      else if (typeof item !== items) invalid(name, "an array matching " + kind.type)
    }
  }
  if (kind.depth > 1 || (kind.depth && !items)) check(JSON.parse(text), kind.depth)
  return text
}

function pathText(value: unknown, name: string) {
  if (value instanceof URL) {
    if (value.protocol !== "file:" || value.hostname || /%2f/i.test(value.pathname))
      invalid(name, "a local file URL")
    value = decodeURIComponent(value.pathname)
  } else if (value instanceof Uint8Array) {
    value = decoder.decode(copyInput(value, name, "u8").data)
  }
  if (typeof value !== "string" || value.includes("\0")) invalid(name, "a path without NUL bytes")
  return value
}

type Group = Extract<Shape, { kind: "tuple" | "record" }>
type Tagged = Extract<Shape, { kind: "tagged" }>
type Variant = Tagged["variants"][number]
// A missing field that has a default arrives as undefined. An inherited one is not missing.
function fields(
  value: unknown,
  spec: Group,
  name: string,
  visit: (value: unknown, field: Group["fields"][number], path: string) => void,
) {
  if (
    spec.kind === "tuple"
      ? !Array.isArray(value) || value.length !== spec.fields.length
      : !value || typeof value !== "object" || Array.isArray(value)
  )
    invalid(name, spec.kind === "tuple" ? "a tuple of the declared length" : "an object")
  for (const field of spec.fields) {
    const path = name + "." + field.name
    const missing = field.fallback && !(field.name in (value as object))
    if (!missing && !Object.hasOwn(value as object, field.name)) invalid(path, "an own property")
    visit(missing ? undefined : (value as Record<string, unknown>)[field.name], field, path)
  }
}

// Find the variant and its data. An enum with tags can keep the data in an object of its own.
function selectVariant(value: unknown, spec: Tagged, name: string) {
  if (spec.union) {
    const kind = value === null ? "null" : typeof value
    const index = spec.union.findIndex((type) => type === kind)
    if (index < 0) invalid(name, "a declared union member")
    return { index, payload: spec.variants[index]!.payload, value, path: name, levels: 0 }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(name, "an object")
  const data = value as Record<string, unknown>
  const key = spec.tag ?? "tag"
  const path = name + "." + key
  if (!Object.hasOwn(data, key)) invalid(path, "an own property")
  const tag = data[key]
  if (typeof tag !== "string") invalid(path, "a string")
  const index = spec.variants.findIndex((v) => v.name === tag)
  if (index < 0) invalid(path, "a declared enum variant", true)
  const { payload, flat } = spec.variants[index]!
  if (flat) return { index, payload, value, path: name, levels: 0 }
  const hasValue = Object.hasOwn(data, "value")
  if (payload && !hasValue) invalid(name + ".value", "an own property")
  if (!payload && hasValue) invalid(name, "a variant without a value")
  const inner = payload ? data.value : undefined
  return { index, payload, value: inner, path: name + ".value", levels: 1 }
}

// The object for a variant, in the same form as `selectVariant` reads it.
function makeVariant({ tag = "tag" }: Tagged, { name, payload, flat }: Variant, value: unknown) {
  if (flat) return { [tag]: name, ...(value as object | undefined) }
  return payload ? { [tag]: name, value } : { [tag]: name }
}

function input(value: unknown, spec: Shape, name: string, args: Input[], refs: Handles): void {
  if (spec.kind === "tagged") {
    const selected = selectVariant(value, spec, name)
    args.push(selected.index)
    for (const [i, arm] of spec.variants.entries()) {
      if (!arm.payload) continue
      if (i === selected.index) input(selected.value, arm.payload, selected.path, args, refs)
      else empty(arm.payload, args)
    }
    return
  }
  if (spec.kind !== "leaf") {
    fields(value, spec, name, (item, field, path) => {
      if (field.fallback) args.push(Number(item !== undefined))
      if (field.fallback && item === undefined) empty(field.value, args)
      else input(item, field.value, path, args, refs)
    })
    return
  }
  if (spec.reference) {
    args.push(refs.references!.read(value).slot)
    retain(refs, value)
    return
  }
  if (spec.opaque) {
    args.push(retain(refs, value, spec.opaque, name))
    return
  }
  if (spec.optional) {
    if (value === null) return empty(spec, args)
    args.push(1)
  }
  if (spec.view) {
    args.push(
      spec.view === "Uint8ClampedArray"
        ? copyInput(value, name, spec.view)
        : copyBuffer(value, name, spec.view),
    )
    return
  }
  if (spec.encoding === "path") value = pathText(value, name)
  else if (spec.encoding) {
    if (typeof value !== "string") invalid(name, "a string")
    const units =
      spec.encoding === "utf16" ? new Uint16Array(value.length) : new Uint8Array(value.length)
    for (let i = 0; i < value.length; i++) {
      const n = value.charCodeAt(i)
      if (spec.encoding === "latin1" && n > 255) invalid(name, "a Latin-1 string", true)
      units[i] = n
    }
    args.push({ data: new Uint8Array(units.buffer), length: units.length })
    return
  }
  if (spec.encoded || spec.list || spec.recursive) {
    args.push(encodeList(value, spec.encoded ?? { ...spec, optional: false }, name, refs))
    return
  }
  if (spec.json) value = encodeJson(value, spec.json, name)
  if (spec.type === "str" || spec.type === "array")
    args.push(copyInput(value, name, spec.type === "str" ? "str" : spec.element!, spec.size))
  else args.push(refinedScalar(value, spec, name, refs))
}

const dateTime = Date.prototype.getTime
// The milliseconds whose nanoseconds fit in 64 bits.
const maxTimestamp = 9223372036854
const textSpec: Leaf = { kind: "leaf", type: "str", optional: false }

function scalar(value: unknown, spec: Leaf, name: string): Scalar {
  if (spec.date) {
    let ms: number
    try {
      ms = dateTime.call(value)
    } catch {
      return invalid(name, "a Date")
    }
    if (!Number.isFinite(ms)) return invalid(name, "a valid Date", true)
    return spec.date === "ns" && Math.abs(ms) > maxTimestamp
      ? invalid(name, "a Date from 1677 to 2262", true)
      : BigInt(ms)
  }
  const { type, enumeration } = spec
  const expected = "a valid " + type
  if (enumeration) {
    const choices: unknown[] = enumeration.numbers ?? enumeration.variants
    const kind = enumeration.numbers ? "number" : "string"
    if (typeof value !== kind) invalid(name, "a " + kind)
    const index = choices.indexOf(value)
    return index < 0 ? invalid(name, "a declared enum variant", true) : index
  }
  if (type === "bool")
    return typeof value === "boolean" ? Number(value) : invalid(name, "a boolean")
  if (type === "u64" || type === "i64") {
    if (typeof value !== "bigint") invalid(name, "a bigint")
    const cast = type === "u64" ? BigInt.asUintN : BigInt.asIntN
    return cast(64, value) === value ? value : invalid(name, expected, true)
  }
  if (typeof value !== "number") invalid(name, "a number")
  if (!Number.isFinite(value)) invalid(name, expected, true)
  if (type === "f32" && Math.abs(value) > 3.4028234663852886e38) invalid(name, expected, true)
  if (type[0] === "i" || type[0] === "u") {
    const limit = 2 ** (Number(type.slice(1)) - (type[0] === "i" ? 1 : 0))
    if (!Number.isInteger(value) || value < (type[0] === "i" ? -limit : 0) || value >= limit)
      invalid(name, expected, true)
  }
  return value
}

// Blood has the rules of the types, so it also decides whether a value satisfies one.
function refinedScalar(value: unknown, spec: Leaf, name: string, refs: Handles): Scalar {
  const raw = scalar(value, spec, name)
  const expected = spec.refined?.expected
  return !expected || refs.allows(spec.refined!.name, raw) ? raw : invalid(name, expected, true)
}

// A Map, Set or Date has no enumerable keys, so reading one as an object would lose its contents.
function plainObject(value: unknown, name: string): Record<string, unknown> {
  const proto = value && typeof value === "object" ? Object.getPrototypeOf(value) : undefined
  if (proto === undefined || (proto && Object.getPrototypeOf(proto)))
    invalid(name, "a plain object")
  return value as Record<string, unknown>
}

function setItems(value: unknown, name: string): unknown[] {
  let items: Iterable<unknown>
  try {
    items = Set.prototype.values.call(value as Set<unknown>)
  } catch {
    return invalid(name, "a Set")
  }
  return Array.from(items)
}

function encodeList(value: unknown, list: Shape, name: string, refs: Handles): Bytes {
  let buffer = new Uint8Array(128)
  let used = 0
  function append(bytes: Uint8Array) {
    const end = used + bytes.length
    if (end > 0xffffffff) invalid(name, "a vector that fits WebAssembly memory", true)
    if (end > buffer.length) {
      const grown = new Uint8Array(Math.max(end, buffer.length * 2))
      grown.set(buffer)
      buffer = grown
    }
    buffer.set(bytes, used)
    used = end
  }
  function number(type: Numeric, n: Scalar) {
    const data = new views[type](1)
    data[0] = n
    append(new Uint8Array(data.buffer))
  }
  function entries(value: unknown, element: Shape, path: string, level: number) {
    const object = plainObject(value, path)
    const keys = Object.keys(object)
    number("u64", BigInt(keys.length))
    for (const key of keys) {
      const field = path + "." + key
      if (!Object.hasOwn(object, key)) invalid(field, "an own property")
      write(key, textSpec, field, level)
      write(object[key], element, field, level + 1)
    }
  }
  function rows(value: unknown, spec: Leaf, path: string, level: number) {
    const element = spec.list!
    if (spec.collection?.endsWith("Map")) return entries(value, element, path, level)
    if (spec.collection) value = setItems(value, path)
    if (!Array.isArray(value)) invalid(path, "an array")
    const count = value.length
    if (!Number.isInteger(count) || count < 0 || count > 0xffffffff)
      invalid(path, "a valid array length", true)
    sized(count, spec.size, path, "an array")
    number("u64", BigInt(count))
    for (let i = 0; i < count; i++) {
      const key = path + "." + i
      if (!Object.hasOwn(value, i)) invalid(key, "an own property")
      write(value[i], element, key, level + 1)
    }
  }
  function write(value: unknown, spec: Shape, path: string, level: number): void {
    if (spec.kind === "leaf" && spec.recursive) {
      if (level >= maxLevels) invalid(name, `a value with at most ${maxLevels} levels`, true)
      return write(value, refs.layouts[spec.recursive.layout]!, path, level)
    }
    if (spec.kind === "tagged") {
      const { index, payload, value: inner, path: field, levels } = selectVariant(value, spec, path)
      number("u32", index)
      if (payload) write(inner, payload, field, level + levels)
      return
    }
    if (spec.kind !== "leaf") {
      fields(value, spec, path, (item, field, key) => {
        if (field.fallback) number("u8", Number(item !== undefined))
        if (!field.fallback || item !== undefined) write(item, field.value, key, level + 1)
      })
      return
    }
    if (spec.optional) {
      number("u8", Number(value !== null))
      if (value === null) return
    }
    if (spec.list) return rows(value, spec, path, level)
    if (spec.reference || spec.encoding || spec.view) {
      const single: Input[] = []
      input(value, spec, path, single, refs)
      const part = single[0]!
      if (typeof part !== "object") return number("u64", part)
      number("u64", BigInt(part.length))
      append(part.data)
      return
    }
    if (spec.opaque) return number("u64", retain(refs, value, spec.opaque, path))
    if (spec.type === "str" || spec.element) {
      if (spec.json) value = encodeJson(value, spec.json, path)
      const { data, length } = spec.element
        ? viewBytes(value, path, spec.element, spec.size)
        : copyInput(value, path, "str")
      number("u64", BigInt(length))
      append(data)
    } else if (spec.type !== "array" && spec.type !== "()") {
      number(spec.type === "bool" ? "u8" : spec.type, refinedScalar(value, spec, path, refs))
    }
  }
  write(value, list, name, 0)
  return { data: buffer.subarray(0, used), length: used }
}

function decodeList(
  data: Uint8Array,
  list: Shape,
  refs: Handles,
  instances: object[] = [],
): unknown {
  let offset = 0
  let used = 0
  function take(size: number) {
    if (size > data.length - offset) throw new RangeError("Blood returned a truncated vector.")
    offset += size
    return data.subarray(offset - size, offset)
  }
  function count() {
    const bytes = take(8)
    const n = Number(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true))
    if (n > data.length - offset) throw new RangeError("Blood returned an invalid vector length.")
    return n
  }
  function rows({ list, collection }: Leaf, level: number): unknown {
    const next = () => read(list!, level + 1)
    const length = count()
    if (collection?.endsWith("Map"))
      // Object.fromEntries defines own properties, including one named __proto__.
      return Object.fromEntries(
        Array.from({ length }, () => [decoder.decode(take(count())), next()]),
      )
    const items = Array.from({ length }, next)
    return collection ? new Set(items) : items
  }
  function read(spec: Shape, level: number): unknown {
    if (spec.kind === "leaf" && spec.recursive) {
      if (level >= maxLevels)
        throw Object.assign(
          new Error(`Blood returned a value with more than ${maxLevels} levels.`),
          { code: "ERR_BLOOD_RESULT" },
        )
      return read(refs.layouts[spec.recursive.layout]!, level)
    }
    if (spec.kind === "tagged") {
      const bytes = take(4)
      const tag = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)
      const arm = spec.variants[tag]
      if (!arm)
        throw Object.assign(new Error("Blood returned an unknown enum variant."), {
          code: "ERR_BLOOD_RESULT",
        })
      const inner = spec.union || arm.flat ? level : level + 1
      const value = arm.payload && read(arm.payload, inner)
      return spec.union ? value : makeVariant(spec, arm, value)
    }
    if (spec.kind !== "leaf")
      return spec.kind === "tuple"
        ? spec.fields.map((f) => read(f.value, level + 1))
        : Object.fromEntries(spec.fields.map((f) => [f.name, read(f.value, level + 1)]))
    if (spec.instance) return take(1)[0] ? instances[used++]! : null
    if (spec.optional && !take(1)[0]) return null
    if (spec.list) return rows(spec, level)
    if (spec.type === "str") return result(take(count()), spec)
    const ctor = views[spec.element ?? (spec.type === "bool" ? "u8" : (spec.type as Numeric))]
    const bytes = take((spec.element ? count() : 1) * ctor.BYTES_PER_ELEMENT)
    const values = new ctor(bytes.slice().buffer)
    return output(spec.element ? values : values[0], spec, refs)
  }
  const out = read(list, 0)
  if (offset !== data.length) throw new RangeError("Blood returned extra vector bytes.")
  return out
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

function output(value: unknown, spec: Leaf, refs: Handles) {
  if (spec.encoded) return decodeList(value as Uint8Array, spec.encoded, refs)
  if (spec.reference) return refs.references!.resolve(value as bigint)
  if (spec.opaque) return lookup(refs, value as bigint, spec.opaque)
  return result(value, spec)
}

function result(value: unknown, spec: Leaf) {
  if (value === null || spec.type === "()") return value
  if (spec.date) {
    const date = new Date(Number(value))
    if (!Number.isFinite(dateTime.call(date)))
      throw Object.assign(new Error("Blood returned a timestamp outside the Date range."), {
        code: "ERR_BLOOD_RESULT",
      })
    return date
  }
  if (spec.enumeration) {
    const name = spec.enumeration.variants[value as number]
    if (name === undefined)
      throw Object.assign(new Error("Blood returned an unknown enum variant."), {
        code: "ERR_BLOOD_RESULT",
      })
    return spec.enumeration.numbers?.[value as number] ?? name
  }
  if (spec.type === "str") {
    const text = decoder.decode(value as Uint8Array<ArrayBuffer>)
    return spec.json ? JSON.parse(text) : text
  }
  if (spec.view) {
    const bytes = value as Uint8Array<ArrayBuffer>
    if (spec.view === "DataView") return new DataView(bytes.buffer)
    if (spec.view === "Uint8ClampedArray") return new Uint8ClampedArray(bytes.buffer)
    return bytes.buffer
  }
  if (spec.encoding) {
    const units = value as Uint16Array | Uint8Array
    let text = ""
    for (let i = 0; i < units.length; i += 4096)
      text += String.fromCharCode(...units.subarray(i, i + 4096))
    return text
  }
  if (spec.type === "bool") return Boolean(value)
  if (spec.type === "u64") return BigInt.asUintN(64, value as bigint)
  if (/^([iu])(8|16|32)$/.test(spec.type)) {
    const shift = 32 - Number(spec.type.slice(1))
    const n = (value as number) << shift
    return spec.type[0] === "i" ? n >> shift : n >>> shift
  }
  return value
}

const iteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()))
// A null from the optional result ends the iteration. Delegating with yield* passes an argument.
function step(method: (this: object) => unknown) {
  return function (this: object) {
    const value = method.call(this)
    return value === null ? { value: undefined, done: true } : { value, done: false }
  }
}

// Reading the message can run more JavaScript, which can throw as well.
function explain(cause: unknown) {
  try {
    const message = (cause as Partial<Error> | undefined)?.message as unknown
    return typeof message === "string" ? message : `${cause}`
  } catch {
    return "The callback threw a value without a message."
  }
}

type Receiver = { instance: object; handle: bigint } | undefined
// An instance that a call uses. A function that moves it owns the state afterwards.
type Hold = { instance: object; exclusive: boolean; moved?: string }
type Callback = { call: Function; caught?: true }

// This module ships in the browser package. Keep runtime dependencies out of it.
export async function instantiateModule(
  bytes: ArrayBuffer | Uint8Array<ArrayBuffer>,
  functions: Binding[],
  classes: ClassType[],
  enums: Record<string, Record<string, number | string>>,
  hasReferences: boolean,
  layouts: Layouts = {},
) {
  const references = hasReferences ? createReferences() : undefined
  let runtime: Runtime | undefined
  let outputs: unknown[] = []
  let handles: Handles | undefined
  let failure: string | undefined
  let callbacks: Callback[] | undefined
  // Blood can call JavaScript again after a failure. It fails with the first exception.
  let thrown: { cause: unknown } | undefined
  let failed = false
  let reply: Uint8Array | undefined
  const registry = new Map<
    string,
    {
      handles: WeakMap<object, bigint>
      attach(handle: bigint): object
      retire(instance: object): void
    }
  >()
  const busy = new WeakSet<object>()
  function idle(instance: object) {
    if (busy.has(instance))
      throw Object.assign(new Error("Finish the current call before using this instance."), {
        code: "ERR_BLOOD_BUSY",
      })
  }
  // Keep an instance out of other calls until this one ends.
  function hold(
    held: Hold[],
    instance: object,
    handle: bigint,
    { name, mutable, move }: Pick<ClassType, "name" | "mutable" | "move">,
  ) {
    if (!handle)
      throw Object.assign(new Error("This instance is disposed. Create a new instance."), {
        code: "ERR_BLOOD_DISPOSED",
      })
    idle(instance)
    busy.add(instance)
    held.push({ instance, exclusive: !!(mutable || move), ...(move && { moved: name }) })
  }
  function allows(type: string, value: Scalar) {
    if (!runtime) throw error("ERR_BLOOD_CLOSED")
    const rule = runtime[`bj_rule_${type}`]
    if (!rule)
      throw new TypeError(`Missing WebAssembly rule for ${type}. Load the matching .wasm file.`)
    try {
      return Boolean(rule(value))
    } catch (cause) {
      runtime = undefined
      throw error("ERR_BLOOD_TRAP", cause)
    }
  }
  const env: WebAssembly.ModuleImports = {
    bj_copy_reply(_ctx: bigint, ptr: number, len: number) {
      if (!reply || reply.byteLength !== len >>> 0) return 0
      new Uint8Array(runtime!.memory.buffer, ptr >>> 0, len >>> 0).set(reply)
      reply = undefined
      return 1
    },
    bj_callback_ok() {
      return Number(!failed)
    },
    bj_problem() {
      return BigInt(reply!.byteLength)
    },
    bj_none(ctx: bigint) {
      outputs[Number(ctx)] = null
    },
    bj_put_bool(ctx: bigint, n: number) {
      outputs[Number(ctx)] = Boolean(n)
    },
    bj_failure(_ctx: bigint, ptr: number, len: number) {
      failure = decoder.decode(new Uint8Array(runtime!.memory.buffer, ptr >>> 0, len >>> 0))
    },
  }
  for (const [type, ctor] of Object.entries(views)) {
    env["bj_put_" + type] = (ctx: bigint, n: Scalar) => {
      outputs[Number(ctx)] = n
    }
    env["bj_write_" + type] = (ctx: bigint, ptr: number, len: number) => {
      outputs[Number(ctx)] = new ctor(runtime!.memory.buffer, ptr >>> 0, len >>> 0).slice()
    }
  }
  for (const fn of functions)
    for (const p of fn.params) {
      const cb = p.value.kind === "leaf" ? p.value.callback : undefined
      if (!cb) continue
      const unit = cb.result.type === "()"
      // WebAssembly expects a bigint for 64-bit numbers and for the size of a reply.
      const wide = /^(?:[iu]64|str|array)$/.test(cb.result.type)
      env["bj_" + cb.symbol] = (ctx: bigint, ...args: Scalar[]) => {
        const { call, caught } = callbacks![Number(ctx)]!
        failed = false
        try {
          let index = 0
          const values = cb.params.map((spec) => {
            const n = args[index++]!
            if (spec.type !== "str" && spec.type !== "array") return output(n, spec, handles!)
            const len = args[index++] as number
            const ctor = views[spec.element ?? "u8"]
            const data = new ctor(runtime!.memory.buffer, (n as number) >>> 0, len >>> 0)
            return output(spec.element ? data.slice() : data, spec, handles!)
          })
          const value = call(...values)
          if (unit) return
          const replies: Input[] = []
          input(value, cb.result, "callback result", replies, handles!)
          const answer = replies[0]!
          if (typeof answer !== "object") return answer
          reply = answer.data
          return BigInt(reply.byteLength)
        } catch (cause) {
          failed = true
          if (caught) reply = new TextEncoder().encode(explain(cause))
          else thrown ??= { cause }
          return wide ? 0n : 0
        }
      }
    }
  const { instance } = await WebAssembly.instantiate(bytes, { env })
  runtime = instance.exports as unknown as Runtime
  runtime.__wasm_call_ctors?.()
  // A store holds the state of every instance of a class.
  const stores = new Map<string, bigint>()
  for (const { name } of classes) {
    const store = runtime[`bj_store_${name}`]?.()
    if (!store || typeof runtime[`bj_drop_${name}`] !== "function")
      throw new TypeError(`Missing WebAssembly storage for ${name}. Load the matching .wasm file.`)
    stores.set(name, store)
  }

  function wrap(
    {
      name,
      params,
      result: ret,
      error: fallible,
      faults = [null],
      requires,
      member,
      stores: used = [],
    }: Binding,
    index: number,
  ) {
    const symbol = `bj_fn_${index}` as const
    const mutates = params.some((p) => p.mutable)
    const required = params.findLastIndex((p) => !p.fallback) + 1
    if (typeof runtime?.[symbol] !== "function")
      throw new TypeError(`Missing WebAssembly export for ${name}. Load the matching .wasm file.`)
    const direct =
      ret.kind === "leaf" && !ret.optional && ret.type !== "str" && ret.type !== "array"
    const contexts: bigint[] = []
    // Blood gave up these instances, so JavaScript owns them even if it cannot read the rest.
    const claims: (() => void)[] = []
    function reader(spec: Shape, returned = false): () => unknown {
      if (spec.kind === "tagged") {
        const i = contexts.length
        contexts.push(BigInt(i))
        const cases = spec.variants.map((arm) => ({
          arm,
          read: arm.payload ? reader(arm.payload) : () => null,
        }))
        return () => {
          const selected = cases[outputs[i] as number]
          if (!selected)
            throw Object.assign(new Error("Blood returned an unknown enum variant."), {
              code: "ERR_BLOOD_RESULT",
            })
          const value = selected.read()
          return spec.union ? value : makeVariant(spec, selected.arm, value)
        }
      }
      if (spec.kind !== "leaf") {
        const fields = spec.fields.map((f) => [f.name, reader(f.value)] as const)
        return spec.kind === "tuple"
          ? () => fields.map(([, read]) => read())
          : () => Object.fromEntries(fields.map(([k, read]) => [k, read()]))
      }
      const i = contexts.length
      if (!returned) contexts.push(BigInt(i))
      if (spec.list || spec.recursive) {
        const list = { ...spec, optional: false }
        const table = contexts.length
        if (spec.owning) {
          contexts.push(BigInt(table))
          claims.push(() => {
            const entries = (outputs[table] as BigUint64Array | undefined) ?? []
            outputs[table] = Array.from({ length: entries.length / 3 }, (_, n) =>
              registry.get(classes[Number(entries[3 * n])]!.name)!.attach(entries[3 * n + 2]!),
            )
          })
        }
        return () =>
          outputs[i] === null
            ? null
            : decodeList(
                outputs[i] as Uint8Array,
                list,
                handles!,
                spec.owning && (outputs[table] as object[]),
              )
      }
      if (spec.reference) return () => references!.resolve(outputs[i] as bigint)
      // A constructor attaches the handle to the object that JavaScript already created.
      if (spec.instance && member?.kind !== "new") {
        const { name } = spec.instance
        claims.push(() => {
          outputs[i] = outputs[i] ? registry.get(name)!.attach(outputs[i] as bigint) : null
        })
        return () => outputs[i]
      }
      return spec.opaque
        ? () => lookup(handles!, outputs[i] as bigint, spec.opaque)
        : () => result(outputs[i], spec)
    }
    const read = reader(ret, direct)
    if (fallible) contexts.push(0n)
    const which = contexts.length
    if (faults.length > 1) contexts.push(BigInt(which))
    const problems = faults.map((fault) =>
      fault && fault !== "thrown" ? reader(fault) : () => ({ tag: "ERR_BLOOD_RESULT" }),
    )
    // A result that the call returns directly has the first place without a context.
    const broken = contexts.length + 1
    if (requires) contexts.push(BigInt(broken))
    function run(held: Hold[], receiver: Receiver, values: unknown[]) {
      const inputs: Scalar[] = used.map((owner) => stores.get(owner)!)
      if (receiver) {
        hold(held, receiver.instance, receiver.handle, { ...member!, name: member!.owner })
        inputs.push(receiver.handle)
      }
      if (!runtime) throw error("ERR_BLOOD_CLOSED")
      if (values.length < required || values.length > params.length) {
        const count = (required < params.length ? required + " to " : "") + params.length
        const plural = params.length === 1 ? "" : "s"
        throw Object.assign(
          new TypeError(`Expected ${count} argument${plural}, received ${values.length}.`),
          { code: "ERR_INVALID_ARG_COUNT" },
        )
      }
      const checked: Input[] = []
      if (callbacks) throw new Error("Call a separate WebAssembly instance from a Blood callback.")
      const borrowed: Callback[] = []
      const refs: Handles = { layouts, allows, ...(references && { references }) }
      params.forEach((p, i) => {
        const value = values[i]
        if (p.fallback) {
          // A missing instance has no handle, which already tells Blood enough.
          if (p.value.kind !== "leaf" || !p.value.instance)
            checked.push(Number(value !== undefined))
          if (value === undefined) return empty(p.value, checked)
        }
        if (mutates && p.value.kind === "leaf" && p.value.element) {
          const view = viewBytes(value, p.name, p.value.element, p.value.size)
          const bytes = view.data
          if (bytes.byteLength) {
            for (const other of checked) {
              if (typeof other !== "object" || !(p.mutable || other.mutable)) continue
              const prior = other.data
              if (
                prior.byteLength &&
                bytes.buffer === prior.buffer &&
                bytes.byteOffset < prior.byteOffset + prior.byteLength &&
                prior.byteOffset < bytes.byteOffset + bytes.byteLength
              )
                invalid(p.name, "a view that does not overlap a mutable borrow")
            }
          }
          checked.push({ ...view, ...(p.mutable && { mutable: true }) })
        } else if (p.value.kind === "leaf" && p.value.callback) {
          if (typeof value !== "function") invalid(p.name, "a function")
          const { caught } = p.value.callback
          checked.push(BigInt(borrowed.length))
          borrowed.push({ call: value, ...(caught && { caught }) })
        } else if (p.value.kind === "leaf" && p.value.instance) {
          const { name, external, optional, mutable, move } = p.value.instance
          if (optional && value === null) return checked.push(0n)
          const instance = value as object
          const handle = registry.get(name)!.handles.get(instance)
          if (handle === undefined)
            invalid(p.name, `${external ? "a handle from" : "an instance of"} ${name}`)
          // Parameters that only read a class can name the same instance.
          const known = held.find((h) => h.instance === instance)
          if (!known) hold(held, instance, handle, p.value.instance)
          else if (known.exclusive || mutable || move) invalid(p.name, "a separate instance")
          checked.push(handle)
        } else input(value, p.value, p.name, checked, refs)
      })
      handles = refs
      callbacks = borrowed
      const allocations: [number, number, Uint8Array | undefined][] = []
      let exception: typeof thrown
      failure = undefined
      try {
        for (const value of checked) {
          if (typeof value !== "object") {
            inputs.push(value)
            continue
          }
          const n = value.data.byteLength
          const p = n ? runtime.blood_alloc(n, 16) >>> 0 : 0
          if (n && !p) throw new RangeError("Failed to allocate WebAssembly input.")
          if (p) {
            allocations.push([p, n, value.mutable ? value.data : undefined])
            new Uint8Array(runtime.memory.buffer, p, n).set(value.data)
          }
          inputs.push(p, value.length)
        }
        try {
          const raw = runtime[symbol]!(...inputs, ...contexts)
          if (direct) outputs[0] = raw
        } finally {
          // Blood may grow linear memory before returning or trapping.
          if (mutates)
            for (const [p, n, target] of allocations)
              if (target) target.set(new Uint8Array(runtime.memory.buffer, p, n))
        }
        for (const [p, n] of allocations) runtime.blood_free(p, n)
      } catch (cause) {
        // Even calling blood_free after a trap can re-enter a poisoned instance.
        runtime = undefined
        handles = undefined
        outputs = []
        if (thrown) throw thrown.cause
        throw error("ERR_BLOOD_TRAP", cause)
      } finally {
        exception = thrown
        callbacks = undefined
        thrown = undefined
        reply = undefined
      }
      try {
        for (const claim of claims) claim()
        if (requires && outputs[broken])
          throw Object.assign(new RangeError(requires[(outputs[broken] as number) - 1]), {
            code: "ERR_BLOOD_REQUIRES",
          })
        for (const { instance, moved } of held) if (moved) registry.get(moved)!.retire(instance)
        if (failure !== undefined) {
          const kind = faults.length > 1 ? (outputs[which] as number) : 0
          if (exception && faults[kind] === "thrown") throw exception.cause
          // An enum gives its variant as the tag. A system error has its own code.
          const { tag: code, ...rest } = problems[kind]!() as { tag?: string }
          const fault = faults[kind]
          const variants =
            fault && fault !== "thrown" && fault.kind === "tagged" ? fault.variants : []
          const name = variants.find((v) => v.name === code)?.error ?? "Error"
          throw Object.assign(new globalThis[name](failure), { code, ...rest })
        }
        const value = read()
        return member?.chain ? receiver!.instance : value
      } finally {
        handles = undefined
        outputs = []
      }
    }
    return (receiver: Receiver, ...values: unknown[]) => {
      const held: Hold[] = []
      try {
        return run(held, receiver, values)
      } finally {
        for (const { instance } of held) busy.delete(instance)
      }
    }
  }
  const calls = functions.map(wrap)
  const exports: Record<string, unknown> = { ...references?.methods }
  for (const [name, value] of Object.entries(enums))
    Object.defineProperty(exports, name, { value, enumerable: true })
  for (const [index, fn] of functions.entries()) {
    if (fn.member) continue
    const call = calls[index]!.bind(null, undefined)
    const [name, key] = fn.name.split(".") as [string, string?]
    if (fn.constant) Object.defineProperty(exports, name, { value: call(), enumerable: true })
    else if (!key) exports[name] = call
    else {
      // The functions of a type that is no class. Loops over an enum only see its variants.
      const enumerable = !Object.hasOwn(enums, name)
      const object = (exports[name] ??= {})
      Object.defineProperty(object, key, {
        value: call,
        enumerable,
        configurable: true,
        writable: true,
      })
    }
  }
  for (const value of Object.values(enums)) Object.freeze(value)
  for (const { name: owner, external } of classes) {
    const ctor = functions.findIndex((fn) => fn.member?.owner === owner && fn.member.kind === "new")
    const create =
      calls[ctor] ??
      (() => {
        throw Object.assign(
          new TypeError(
            "Only Blood creates this value. Call an exported function that returns it.",
          ),
          { code: "ERR_BLOOD_CONSTRUCTOR" },
        )
      })
    const store = stores.get(owner)!
    const drop = `bj_drop_${owner}` as const
    const closing = functions.findIndex((fn) => fn.member?.owner === owner && fn.member.dispose)
    const finalizers = new FinalizationRegistry<bigint>((handle) => {
      try {
        runtime?.[drop]!(store, handle)
      } catch {
        // The function that ends an instance trapped. Nobody can catch that here.
        runtime = undefined
      }
    })
    const handles = new WeakMap<object, bigint>()
    function receiver(instance: object) {
      const handle = handles.get(instance)
      if (handle === undefined)
        throw Object.assign(
          new TypeError(
            external
              ? "Pass an external handle from this factory."
              : "Call the method on its original Blood class.",
          ),
          { code: "ERR_BLOOD_RECEIVER" },
        )
      return handle
    }
    function attach(instance: object, handle: bigint) {
      handles.set(instance, handle)
      finalizers.register(instance, handle, instance)
      return instance
    }
    function retire(instance: object) {
      if (runtime && !runtime[drop]!(store, handles.get(instance)!))
        throw Object.assign(new Error("Blood could not release the instance."), {
          code: "ERR_BLOOD_DISPOSE",
        })
      handles.set(instance, 0n)
      finalizers.unregister(instance)
    }
    function explicit(method: (this: object, ...args: unknown[]) => unknown) {
      return function (instance: object, ...args: unknown[]) {
        if (!arguments.length)
          throw Object.assign(new TypeError("Pass an external handle as the first argument."), {
            code: "ERR_INVALID_ARG_COUNT",
          })
        return method.call(instance, ...args)
      }
    }
    class BloodClass {
      constructor(...args: unknown[]) {
        attach(this, create(undefined, ...args) as bigint)
      }
      dispose(...args: unknown[]) {
        if (args.length)
          throw Object.assign(
            new TypeError(
              external
                ? "Pass only the external handle to dispose()."
                : "Call dispose() without arguments.",
            ),
            {
              code: "ERR_INVALID_ARG_COUNT",
            },
          )
        const handle = receiver(this)
        idle(this)
        if (!handle) return
        if (callbacks) throw new Error("Do not dispose an instance during a WebAssembly callback.")
        if (closing < 0) retire(this)
        else calls[closing]!({ instance: this, handle })
      }
      [Symbol.dispose]() {
        this.dispose()
      }
    }
    function wrapHandle(handle: bigint) {
      const instance = external
        ? Object.freeze(Object.create(null))
        : Object.create(BloodClass.prototype)
      return attach(instance, handle)
    }
    registry.set(owner, { handles, attach: wrapHandle, retire })
    const factory = external
      ? (...args: unknown[]) => wrapHandle(create(undefined, ...args) as bigint)
      : BloodClass
    if (external)
      Object.defineProperty(factory, "dispose", { value: explicit(BloodClass.prototype.dispose) })
    Object.defineProperty(factory, "name", { value: owner })
    for (const [i, method] of functions.entries()) {
      if (method.member?.owner !== owner || method.member.kind === "new" || i === closing) continue
      const isStatic = method.member.kind === "static"
      const call = calls[i]!
      const invoke = isStatic
        ? call.bind(null, undefined)
        : function (this: object, ...args: unknown[]) {
            return call({ instance: this, handle: receiver(this) }, ...args)
          }
      const { iterator } = method.member
      if (iterator) Object.setPrototypeOf(BloodClass.prototype, iteratorPrototype)
      Object.defineProperty(
        isStatic || external ? factory : BloodClass.prototype,
        method.member.name,
        method.member.access
          ? { [method.member.access]: invoke, configurable: true }
          : {
              value: iterator ? step(invoke) : external && !isStatic ? explicit(invoke) : invoke,
              configurable: true,
              writable: true,
            },
      )
    }
    exports[owner] = factory
  }
  return exports
}
