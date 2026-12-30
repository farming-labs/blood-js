import type { Binding, Leaf, Numeric, Shape } from "./types.js"

type Scalar = number | bigint
interface Runtime {
  [key: `bj_drop_${string}`]: (handle: bigint) => number
  memory: WebAssembly.Memory
  blood_alloc(length: number, alignment: number): number
  blood_free(pointer: number, length: number): void
  __wasm_call_ctors?(): void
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

type Bytes = { data: Uint8Array; length: number }
function copyInput(value: unknown, name: string, kind: Numeric | "str"): Bytes {
  if (kind === "str") {
    if (typeof value !== "string") invalid(name, "a string")
    const data = new TextEncoder().encode(value)
    return { data, length: data.length }
  }
  const ctor = views[kind]
  if (!(value instanceof ctor) || !(value.buffer instanceof ArrayBuffer))
    invalid(name, "an unshared " + ctor.name)
  try {
    const data = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
    return { data, length: value.length }
  } catch {
    invalid(name, "an attached " + ctor.name)
  }
}

type Input = Scalar | Bytes
// Inactive payloads still occupy their fixed positions in the WebAssembly signature.
function empty(spec: Shape, args: Input[]) {
  if (spec.kind === "tagged") {
    args.push(0)
    for (const arm of spec.variants) if (arm.payload) empty(arm.payload, args)
  } else if (spec.kind !== "leaf") {
    for (const field of spec.fields) empty(field.value, args)
  } else {
    if (spec.optional) args.push(0)
    if (spec.type === "str" || spec.type === "array") args.push(0, 0)
    else args.push(spec.type === "u64" || spec.type === "i64" ? 0n : 0)
  }
}

type Handles = { values?: Map<bigint, unknown> }
let nextSlot = 1n
function retain(refs: Handles, value: unknown) {
  const slot = nextSlot++
  refs.values ??= new Map()
  refs.values.set(slot, value)
  return slot
}
function lookup(refs: Handles, raw: bigint) {
  const slot = BigInt.asUintN(64, raw)
  if (!refs.values?.has(slot))
    throw Object.assign(new Error("Invalid JSValue. Use a value from the current invocation."), {
      code: "ERR_BLOOD_VALUE",
    })
  return refs.values.get(slot)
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

function input(value: unknown, spec: Shape, name: string, args: Input[], refs: Handles): void {
  if (spec.kind === "tagged") {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid(name, "an object")
    const data = value as Record<string, unknown>
    if (!Object.hasOwn(data, "tag")) invalid(name + ".tag", "an own property")
    const tag = data.tag
    if (typeof tag !== "string") invalid(name + ".tag", "a string")
    const index = spec.variants.findIndex((v) => v.name === tag)
    if (index < 0) invalid(name + ".tag", "a declared enum variant", true)
    args.push(index)
    const hasValue = Object.hasOwn(data, "value")
    for (const [i, arm] of spec.variants.entries()) {
      if (i !== index) {
        if (arm.payload) empty(arm.payload, args)
      } else if (arm.payload) {
        if (!hasValue) invalid(name + ".value", "an own property")
        input(data.value, arm.payload, name + ".value", args, refs)
      } else if (hasValue) invalid(name, "a variant without a value")
    }
    return
  }
  if (spec.kind !== "leaf") {
    if (
      spec.kind === "tuple"
        ? !Array.isArray(value) || value.length !== spec.fields.length
        : !value || typeof value !== "object" || Array.isArray(value)
    )
      invalid(name, spec.kind === "tuple" ? "a tuple of the declared length" : "an object")
    for (const field of spec.fields) {
      const path = name + "." + field.name
      if (!Object.hasOwn(value as object, field.name)) invalid(path, "an own property")
      input((value as Record<string, unknown>)[field.name], field.value, path, args, refs)
    }
    return
  }
  if (spec.opaque) {
    args.push(retain(refs, value))
    return
  }
  if (spec.optional) {
    if (value === null) return empty(spec, args)
    args.push(1)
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
  if (spec.json) value = encodeJson(value, spec.json, name)
  if (spec.type === "str" || spec.type === "array")
    args.push(copyInput(value, name, spec.type === "str" ? "str" : spec.element!))
  else args.push(scalar(value, spec, name))
}

function scalar(value: unknown, spec: Leaf, name: string): Scalar {
  const { type, enumeration } = spec
  const expected = "a valid " + type
  if (enumeration) {
    if (typeof value !== "string") invalid(name, "a string")
    const index = enumeration.variants.indexOf(value)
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

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

function result(value: unknown, spec: Leaf) {
  if (value === null || spec.type === "()") return value
  if (spec.enumeration) return spec.enumeration.variants[value as number]
  if (spec.type === "str") {
    const text = decoder.decode(value as Uint8Array<ArrayBuffer>)
    return spec.json ? JSON.parse(text) : text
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

// This module ships in the browser package. Keep runtime dependencies out of it.
export async function instantiateModule(
  bytes: ArrayBuffer | Uint8Array<ArrayBuffer>,
  functions: Binding[],
) {
  let runtime: Runtime | undefined
  let outputs: unknown[] = []
  let handles: Handles | undefined
  let failure: string | undefined
  let callbacks: Function[] | undefined
  let thrown: { cause: unknown } | undefined
  let reply: Uint8Array | undefined
  const env: WebAssembly.ModuleImports = {
    bj_copy_reply(_ctx: bigint, ptr: number, len: number) {
      if (!reply || reply.byteLength !== len >>> 0) return 0
      new Uint8Array(runtime!.memory.buffer, ptr >>> 0, len >>> 0).set(reply)
      reply = undefined
      return 1
    },
    bj_callback_ok() {
      return Number(!thrown)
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
      env["bj_" + cb.symbol] = (ctx: bigint, ...args: Scalar[]) => {
        try {
          let index = 0
          const values = cb.params.map((t) => {
            const n = args[index++]!
            if (t === "JSValue") return lookup(handles!, n as bigint)
            if (t === "str" || t === "[u8]") {
              const len = args[index++] as number
              const data = new Uint8Array(runtime!.memory.buffer, (n as number) >>> 0, len >>> 0)
              return t === "str" ? decoder.decode(data) : data.slice()
            }
            return result(n, { kind: "leaf", type: t, optional: false })
          })
          const value = callbacks![Number(ctx)]!(...values)
          if (cb.result === "()") return
          if (cb.result === "JSValue") return retain(handles!, value)
          if (cb.result === "str" || cb.result === "Vec<u8>") {
            reply = copyInput(value, "callback result", cb.result === "str" ? "str" : "u8").data
            return BigInt(reply.byteLength)
          }
          return scalar(
            value,
            { kind: "leaf", type: cb.result, optional: false },
            "callback result",
          )
        } catch (cause) {
          thrown = { cause }
          return cb.result === "i64" ||
            cb.result === "u64" ||
            cb.result === "JSValue" ||
            cb.result === "str" ||
            cb.result === "Vec<u8>"
            ? 0n
            : 0
        }
      }
    }
  const { instance } = await WebAssembly.instantiate(bytes, { env })
  runtime = instance.exports as unknown as Runtime
  runtime.__wasm_call_ctors?.()

  function wrap({ name, params, result: ret, error: fallible }: Binding, index: number) {
    const symbol = `bj_fn_${index}` as const
    if (typeof runtime?.[symbol] !== "function")
      throw new TypeError(`Missing WebAssembly export for ${name}. Load the matching .wasm file.`)
    const direct =
      ret.kind === "leaf" && !ret.optional && ret.type !== "str" && ret.type !== "array"
    const contexts: bigint[] = []
    function reader(spec: Shape): () => unknown {
      if (spec.kind === "tagged") {
        const i = contexts.length
        contexts.push(BigInt(i))
        const cases = spec.variants.map((v) => ({
          tag: v.name,
          read: v.payload ? reader(v.payload) : undefined,
        }))
        return () => {
          const selected = cases[outputs[i] as number]
          if (!selected)
            throw Object.assign(new Error("Blood returned an unknown enum variant."), {
              code: "ERR_BLOOD_RESULT",
            })
          return selected.read
            ? { tag: selected.tag, value: selected.read() }
            : { tag: selected.tag }
        }
      }
      if (spec.kind !== "leaf") {
        const fields = spec.fields.map((f) => [f.name, reader(f.value)] as const)
        return spec.kind === "tuple"
          ? () => fields.map(([, read]) => read())
          : () => Object.fromEntries(fields.map(([k, read]) => [k, read()]))
      }
      const i = contexts.length
      if (!direct) contexts.push(BigInt(i))
      return spec.opaque
        ? () => lookup(handles!, outputs[i] as bigint)
        : () => result(outputs[i], spec)
    }
    const read = reader(ret)
    if (fallible) contexts.push(0n)
    return (handle: bigint | undefined, ...values: unknown[]) => {
      if (!runtime) throw error("ERR_BLOOD_CLOSED")
      if (values.length !== params.length)
        throw Object.assign(
          new TypeError(`Expected ${params.length} arguments, received ${values.length}.`),
          { code: "ERR_INVALID_ARG_COUNT" },
        )
      const checked: Input[] = []
      if (callbacks) throw new Error("Call a separate WebAssembly instance from a Blood callback.")
      const borrowed: Function[] = []
      const refs: Handles = {}
      params.forEach((p, i) => {
        const value = values[i]
        if (p.value.kind === "leaf" && p.value.callback) {
          if (typeof value !== "function") invalid(p.name, "a function")
          checked.push(BigInt(borrowed.length))
          borrowed.push(value)
        } else input(value, p.value, p.name, checked, refs)
      })
      handles = refs
      callbacks = borrowed
      const inputs: Scalar[] = handle === undefined ? [] : [handle]
      const allocations: [number, number][] = []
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
            allocations.push([p, n])
            new Uint8Array(runtime.memory.buffer, p, n).set(value.data)
          }
          inputs.push(p, value.length)
        }
        const raw = runtime[symbol]!(...inputs, ...contexts)
        if (direct) outputs[0] = raw
        for (const [p, n] of allocations) runtime.blood_free(p, n)
      } catch (cause) {
        // Even calling blood_free after a trap can re-enter a poisoned instance.
        runtime = undefined
        handles = undefined
        outputs = []
        if (thrown) throw thrown.cause
        throw error("ERR_BLOOD_TRAP", cause)
      } finally {
        callbacks = undefined
        thrown = undefined
        reply = undefined
      }
      try {
        if (failure !== undefined)
          throw Object.assign(new Error(failure), { code: "ERR_BLOOD_RESULT" })
        return read()
      } finally {
        handles = undefined
        outputs = []
      }
    }
  }
  const calls = functions.map(wrap)
  const exports: Record<string, unknown> = {}
  for (const [index, fn] of functions.entries()) {
    if (!fn.member) {
      exports[fn.name] = calls[index]!.bind(null, undefined)
      continue
    }
    if (fn.member.kind !== "new") continue
    const { owner } = fn.member
    const drop = `bj_drop_${owner}` as const
    if (typeof runtime[drop] !== "function")
      throw new TypeError(`Missing WebAssembly destructor for ${owner}.`)
    const finalizers = new FinalizationRegistry<bigint>((handle) => {
      runtime?.[drop]?.(handle)
    })
    const handles = new WeakMap<object, bigint>()
    const busy = new WeakSet<object>()
    function receiver(instance: object) {
      const handle = handles.get(instance)
      if (handle === undefined) throw new TypeError("Call the method on its original Blood class.")
      if (busy.has(instance))
        throw Object.assign(new Error("Finish this method before using the same instance."), {
          code: "ERR_BLOOD_BUSY",
        })
      return handle
    }
    class BloodClass {
      constructor(...args: unknown[]) {
        const handle = calls[index]!(undefined, ...args) as bigint
        handles.set(this, handle)
        finalizers.register(this, handle, this)
      }
      dispose(...args: unknown[]) {
        if (args.length)
          throw Object.assign(new TypeError("Call dispose() without arguments."), {
            code: "ERR_INVALID_ARG_COUNT",
          })
        const handle = receiver(this)
        if (!handle) return
        if (callbacks) throw new Error("Do not dispose an instance during a WebAssembly callback.")
        if (runtime && !runtime[drop]!(handle))
          throw Object.assign(new Error("Blood could not release the instance."), {
            code: "ERR_BLOOD_DISPOSE",
          })
        handles.set(this, 0n)
        finalizers.unregister(this)
      }
      [Symbol.dispose]() {
        this.dispose()
      }
    }
    Object.defineProperty(BloodClass, "name", { value: owner })
    for (const [i, method] of functions.entries()) {
      if (method.member?.owner !== owner || method.member.kind === "new") continue
      const isStatic = method.member.kind === "static"
      const invoke = isStatic
        ? calls[i]!.bind(null, undefined)
        : function (this: object, ...args: unknown[]) {
            const handle = receiver(this)
            if (!handle)
              throw Object.assign(new Error("This instance is disposed. Create a new instance."), {
                code: "ERR_BLOOD_DISPOSED",
              })
            busy.add(this)
            try {
              return calls[i]!(handle, ...args)
            } finally {
              busy.delete(this)
            }
          }
      Object.defineProperty(
        isStatic ? BloodClass : BloodClass.prototype,
        method.member.name,
        method.member.access
          ? { [method.member.access]: invoke, configurable: true }
          : { value: invoke, configurable: true, writable: true },
      )
    }
    exports[owner] = BloodClass
  }
  return exports
}
