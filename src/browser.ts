import type { PlainType } from "./types.js"

interface Value {
  type: PlainType
  optional: boolean
}
interface Binding {
  name: string
  params: (Value & { name: string })[]
  result: Value
}
type Scalar = number | bigint
interface Runtime {
  memory: WebAssembly.Memory
  blood_alloc(length: number, alignment: number): number
  blood_free(pointer: number, length: number): void
  __wasm_call_ctors?(): void
  [key: `bj_fn_${number}`]: (...args: Scalar[]) => Scalar | void
}

function error(code: string, cause?: unknown): Error {
  const message =
    code === "ERR_BLOOD_TRAP"
      ? "Blood trapped in WebAssembly. Call instantiate(bytes) to start a new instance."
      : "This WebAssembly instance is closed. Call instantiate(bytes) again."
  return Object.assign(new Error(message, { cause }), { code })
}

function check(value: unknown, param: Binding["params"][number]): Scalar | Uint8Array | null {
  const { type, optional, name } = param
  if (optional && value === null) return null
  const message = `Pass a valid ${type}${optional ? " or null" : ""} for argument \`${name}\`.`
  function invalid(): never {
    throw Object.assign(new TypeError(message), { code: "ERR_INVALID_ARG_TYPE" })
  }
  function range(): never {
    throw Object.assign(new RangeError(message), { code: "ERR_OUT_OF_RANGE" })
  }
  if (type === "bool") return typeof value === "boolean" ? Number(value) : invalid()
  if (type === "str") return typeof value === "string" ? new TextEncoder().encode(value) : invalid()
  if (type === "[u8]") {
    if (!(value instanceof Uint8Array) || !(value.buffer instanceof ArrayBuffer)) return invalid()
    try {
      return new Uint8Array(value)
    } catch {
      return invalid()
    }
  }
  if (type === "u64" || type === "i64") {
    if (typeof value !== "bigint") return invalid()
    const cast = type === "u64" ? BigInt.asUintN : BigInt.asIntN
    return cast(64, value) === value ? value : range()
  }
  if (typeof value !== "number") return invalid()
  if (!Number.isFinite(value)) return range()
  if (type === "f32" && Math.abs(value) > 3.4028234663852886e38) return range()
  if (type === "i32" && (value | 0) !== value) return range()
  if (type === "u32" && value >>> 0 !== value) return range()
  return value
}

// This module ships in the browser package. Keep runtime dependencies out of it.
export async function instantiateModule(
  bytes: ArrayBuffer | Uint8Array<ArrayBuffer>,
  functions: Binding[],
) {
  let runtime: Runtime | undefined
  let output: Uint8Array | undefined
  let missing = false
  const { instance } = await WebAssembly.instantiate(bytes, {
    env: {
      bj_write(_context: bigint, pointer: number, length: number) {
        output = new Uint8Array(runtime!.memory.buffer, pointer >>> 0, length >>> 0).slice()
      },
      bj_none() {
        missing = true
      },
    },
  })
  runtime = instance.exports as unknown as Runtime
  runtime.__wasm_call_ctors?.()

  function wrap({ name, params, result }: Binding, index: number) {
    const symbol = `bj_fn_${index}` as const
    if (typeof runtime?.[symbol] !== "function") {
      throw new TypeError(`Missing WebAssembly export for ${name}. Load the matching .wasm file.`)
    }
    return (...values: unknown[]) => {
      if (!runtime) throw error("ERR_BLOOD_CLOSED")
      if (values.length !== params.length) {
        throw Object.assign(
          new TypeError(`Expected ${params.length} arguments, received ${values.length}.`),
          { code: "ERR_INVALID_ARG_COUNT" },
        )
      }
      const checked = params.map((param, i) => check(values[i], param))
      const inputs: Scalar[] = []
      const allocations: [number, number][] = []
      missing = false
      try {
        for (const [i, value] of checked.entries()) {
          const param = params[i]!
          if (param.optional) inputs.push(Number(value !== null))
          if (value instanceof Uint8Array) {
            const n = value.byteLength
            const p = n ? runtime.blood_alloc(n, 16) >>> 0 : 0
            if (n && !p) throw new RangeError("Failed to allocate WebAssembly input.")
            if (p) {
              allocations.push([p, n])
              new Uint8Array(runtime.memory.buffer, p, n).set(value)
            }
            inputs.push(p, n)
          } else {
            inputs.push(value ?? (param.type === "u64" || param.type === "i64" ? 0n : 0))
          }
        }
        const sink = result.type === "str" || result.type === "Vec<u8>"
        if (sink || result.optional) inputs.push(0n)
        const raw = runtime[symbol]!(...inputs)
        for (const [p, n] of allocations) runtime.blood_free(p, n)
        if (missing) return null
        if (sink) {
          if (!output) throw new Error("Blood did not return the expected bytes.")
          return result.type === "str"
            ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(output)
            : output
        }
        if (result.type === "bool") return Boolean(raw)
        if (result.type === "u32") return (raw as number) >>> 0
        if (result.type === "u64") return BigInt.asUintN(64, raw as bigint)
        return raw
      } catch (cause) {
        // Even calling blood_free after a trap can re-enter a poisoned instance.
        runtime = undefined
        throw error("ERR_BLOOD_TRAP", cause)
      } finally {
        output = undefined
      }
    }
  }
  return Object.fromEntries(functions.map((fn, i) => [fn.name, wrap(fn, i)]))
}
