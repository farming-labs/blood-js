import { addState } from "./stores.js"
import {
  direct,
  maxLevels,
  owning,
  peel,
  present,
  type Layer,
  type Leaf,
  type Numeric,
  type Shape,
} from "./types.js"

type Variant = Extract<Shape, { kind: "tagged" }>["variants"][number]

export function variant(arm: Variant, field: (value: Shape) => string) {
  const { name, payload, grouped } = arm
  if (!payload) return name
  if (!grouped) return name + "(" + field(payload) + ")"
  if (payload.kind !== "tuple" && payload.kind !== "record")
    throw new TypeError("Expected a grouped payload.")
  if (payload.kind === "tuple")
    return name + "(" + payload.fields.map((f) => field(f.value)).join(", ") + ")"
  return name + " { " + payload.fields.map((f) => f.name + ": " + field(f.value)).join(", ") + " }"
}

function wrapper(v: Leaf) {
  if (v.view) return v.view
  if (v.encoding === "path") return "FilePath"
  if (v.encoding === "utf16") return "UTF16String"
  if (v.encoding === "latin1") return "Latin1String"
}

const key: Leaf = { kind: "leaf", type: "str", optional: false }
// The wire stores each map key immediately before its value.
function entry(value: Leaf): Shape[] {
  return value.collection?.endsWith("Map") ? [key, value.list!] : [value.list!]
}

// How the bridge, which has a namespace of its own, writes the names of the source.
export interface Names {
  namespace: string
  // The full name of a type. One from outside the namespace of the entry already has it.
  path: Path
  // Blood resolves locals before the name of a namespace, so no local can start like one.
  prefix: string
}
type Path = (name: string) => string

function typeArguments(value: Leaf, path: Path) {
  return entry(value)
    .map((field) => listType(field, path))
    .join(", ")
}

// Put a value into a layer.
export function wrap(layer: Layer, value: string, path: Path) {
  return layer === "Box"
    ? `std.Box.new(move ${value})`
    : `${path(layer.name)} { ${layer.field}: ${value} }`
}

// The expression for the value inside a layer.
export function open(layer: Layer, content: Shape, outer: string, path: Path) {
  if (layer !== "Box") return `${outer}.${layer.field}`
  const type = listType(content, path)
  if (owning(content)) return `std.Box.into_inner<${type}>(move ${outer})`
  if (direct(content) && !content.layers) return `std.Box.get<${type}>(${outer})`
  // Only a range turns the view of a vector or an array into a slice.
  const range = /^(?:Vec<|\[)/.test(type) && content.kind === "leaf" && content.type === "array"
  return `std.Box.view<${type}>(${outer})${range ? "[..]" : ""}`
}

// JavaScript counts the time in milliseconds. Round down, also before 1970.
export function makeDate({ date }: Leaf, ms: string, path: Path) {
  return date === "ns"
    ? `std.time.Timestamp { ns: ${ms} * 1000000i64 }`
    : `${path("JSDate")} { milliseconds: ${ms} }`
}
export function milliseconds({ date }: Leaf, expr: string) {
  return date === "ns" ? `std.i64.div_floor(${expr}.ns, 1000000i64)` : expr + ".milliseconds"
}

export function listType(value: Shape, path: Path): string {
  const outer = peel(value)
  if (outer) {
    const { layer, content } = outer
    return layer === "Box" ? `std.Box<${listType(content, path)}>` : path(layer.name)
  }
  if (value.kind === "tagged" && value.option)
    return `Option<${listType(value.variants[1]!.payload!, path)}>`
  if (value.kind === "tuple")
    return "(" + value.fields.map((f) => listType(f.value, path)).join(", ") + ")"
  if (value.kind !== "leaf") return path(value.name!)
  if (value.optional) return `Option<${listType(present(value), path)}>`
  if (value.date) return value.date === "ns" ? "std.time.Timestamp" : path("JSDate")
  if (value.reference) return path("JSReference")
  if (value.recursive) return path(value.recursive.name)
  const name = wrapper(value)
  if (name) return path(name)
  if (value.size)
    return `[${value.list ? listType(value.list, path) : value.element}; ${value.size}]`
  if (value.collection) return `std.${value.collection}<${typeArguments(value, path)}>`
  if (value.list) return `Vec<${listType(value.list, path)}>`
  if (value.element) return value.owned === false ? `[${value.element}]` : `Vec<${value.element}>`
  if (value.opaque) return path(value.opaque)
  if (value.enumeration) return path(value.enumeration.name)
  if (value.refined) return path(value.refined.name)
  if (value.instance) {
    const name = path(value.instance.name)
    return value.instance.optional ? `Option<${name}>` : name
  }
  return value.json?.type ?? value.type
}

export interface ListContext extends Names {
  // The classes of the module, and whether workers use their stores.
  owners: readonly string[]
  shared: boolean
  // The name of the helper for a type that contains itself.
  recursive: (value: Leaf, decode: boolean) => string
}

// Only the generated host can supply a wire slice. Read each field into a local
// before constructing the record so declaration order determines cursor order.
// A helper for a type that contains itself continues the encoding of its caller.
export function listHelper(
  name: string,
  value: Shape,
  decode: boolean,
  { path, prefix, owners, shared, recursive }: ListContext,
  inside?: Leaf,
): string {
  let serial = 0
  const local = () => prefix + serial++
  const bytes = local()
  const cursor = local()
  const lines: string[] = []
  const parts: string[] = []
  const input = `${bytes}: [u8]${inside ? `, mut ${cursor}: u64` : ""}`
  function bind(expression: string, type?: string) {
    const id = local()
    lines.push(`let ${id}${type ? ": " + type : ""} = ${expression}`)
    return id
  }
  function number(kind: Numeric) {
    const width = Number(kind.slice(1)) / 8
    const tag = kind.replace("f", "u")
    const raw =
      width === 1 ? `${bytes}[${cursor}]` : `std.bytes.load_${tag}_le(${bytes}, ${cursor})`
    const id = bind(
      kind.startsWith("f")
        ? `std.${kind}.from_bits(${raw})`
        : kind === "i8"
          ? raw + ".to_i8()"
          : raw,
    )
    lines.push(`${cursor} += ${width}u64`)
    return id
  }
  // An array needs all of its items at once, so each call of this function reads the next one.
  function item(v: Shape) {
    const start = lines.length
    const out = read(v)
    const body = [...lines.splice(start), out]
    const part = `item${parts.length}_${name}`
    const head = `priv fn ${part}(${bytes}: [u8], mut ${cursor}: u64) -> ${listType(v, path)} {`
    parts.push([head, ...body].join("\n    ") + "\n}")
    return part
  }
  function read(v: Shape): string {
    const outer = peel(v)
    if (outer) return bind(wrap(outer.layer, read(outer.content), path))
    if (v.kind === "tagged") {
      const tag = number("u32")
      const arms = v.variants.map((arm, i) => {
        const start = lines.length
        const construct = (v.option ? "" : path(v.name)) + "." + variant(arm, read)
        let body = [...lines.splice(start), construct]
        // In a single function, every level would need stack space for all variants.
        if (inside && !v.option && body.length > 1) {
          const part = `arm${parts.length}_${name}`
          body.unshift(`priv fn ${part}(${input}) -> ${listType(v, path)} {`)
          parts.push(body.join("\n    ") + "\n}")
          body = [`${part}(${bytes}, mut ${cursor})`]
        }
        const last = i === v.variants.length - 1
        if (last) body.unshift(`assert ${tag} == ${i}u32`)
        return `${last ? "_" : i} => { ${body.join("\n")} }`
      })
      return bind(`match ${tag} { ${arms.join(", ")} }`, v.option ? listType(v, path) : undefined)
    }
    if (v.kind !== "leaf") {
      const required = v.fields.filter((f) => !f.fallback)
      const fields = required.map((f) => (v.kind === "tuple" ? "" : f.name + ": ") + read(f.value))
      const record = bind(
        v.kind === "tuple" ? `(${fields.join(", ")})` : `${path(v.name!)} { ${fields.join(", ")} }`,
      )
      for (const field of v.fields.slice(required.length)) {
        lines.push(`if ${number("u8")} != 0u8 {`)
        lines.push(`${record}.${field.name} = ${read(field.value)}`, "}")
      }
      return record
    }
    if (v.optional) {
      const given = number("u8")
      const id = local()
      lines.push(`let ${id}: ${listType(v, path)} = if ${given} != 0u8 {`)
      const inner = read(present(v))
      lines.push(`.Some(${inner})`, "} else { .None }")
      return id
    }
    if (v.recursive) return bind(`${recursive(v, true)}(${bytes}, mut ${cursor})`)
    const wrapped = wrapper(v)
    if (wrapped) {
      const data = read({ kind: "leaf", type: "array", element: v.element!, optional: false })
      const field = v.encoding === "utf16" ? "units" : "bytes"
      return bind(`${path(wrapped)} { ${field}: ${data} }`)
    }
    if (v.date) return bind(makeDate(v, number("i64"), path))
    if (v.reference) return bind(`${path("JSReference")} { slot: ${number("u64")} }`)
    if (v.collection) {
      const count = number("u64")
      const args = typeArguments(v, path)
      const out = bind(
        v.collection.startsWith("BTree")
          ? `std.${v.collection}.new<${args}>()`
          : `std.${v.collection}.with_capacity<${args}>(${count})`,
      )
      const index = bind("0u64")
      lines.push(`while ${index} < ${count} {`)
      const fields = entry(v).map((field) => "move " + read(field))
      lines.push(`${out}.insert(${fields.join(", ")})`, `${index} += 1u64`, "}")
      return out
    }
    if (v.size) {
      const type = listType(v, path)
      lines.push(`assert ${number("u64")} == ${v.size}u64`)
      // Blood can only repeat a value that it copies. Write out all items of any other type.
      const flags = v.list && listType(v.list, path) === "bool"
      if (v.list && !flags) {
        const next = `${item(v.list)}(${bytes}, mut ${cursor})`
        return bind(`[${Array(v.size).fill(next).join(", ")}]`, type)
      }
      const out = bind(`[${flags ? "false" : "0" + v.element}; ${v.size}]`, type)
      const index = bind("0u64")
      lines.push(`while ${index} < ${v.size}u64 {`)
      const next = v.list ? read(v.list) : number(v.element!)
      lines.push(`${out}[${index}] = ${next}`, `${index} += 1u64`, "}")
      return out
    }
    if (v.list || v.element || v.type === "str") {
      const count = number("u64")
      if (v.list || (v.element && v.element !== "u8")) {
        const element = v.list ? listType(v.list, path) : v.element
        const out = bind(`std.Vec.with_capacity<${element}>(${count})`)
        const index = bind("0u64")
        lines.push(`while ${index} < ${count} {`)
        const item = v.list ? read(v.list) : number(v.element!)
        lines.push(`${out}.push(move ${item})`, `${index} += 1u64`, "}")
        return out
      }
      const end = bind(`${cursor} + ${count}`)
      const data = `${bytes}[${cursor}..${end}]`
      const empty = v.json?.depth
        ? `std.Vec.new<${v.json.type.slice(4, -1)}>()`
        : "std.json.Value.Null"
      const result = bind(
        v.json
          ? `std.json.decode_bytes<${v.json.type}>(${data}) catch { _ => { assert false; ${empty} } }`
          : v.element
            ? `${data}.to_vec()`
            : `std.bytes.to_str(${data}) catch { _ => { assert false; "" } }`,
      )
      lines.push(`${cursor} = ${end}`)
      return result
    }
    if (v.enumeration) {
      const index = number("u32")
      const variants = v.enumeration.variants.map(
        (variant, i) => `${i} => ${path(v.enumeration!.name)}.${variant}`,
      )
      return bind(
        `match ${index} { ${variants.join(", ")}, _ => { assert false; ${path(v.enumeration.name)}.${v.enumeration.variants[0]} } }`,
      )
    }
    if (v.opaque) return bind(`${path(v.opaque)} { slot: ${number("u64")} }`)
    if (v.type === "array" || v.type === "()") throw new TypeError("Expected a numeric field.")
    const raw = v.type === "bool" ? bind(number("u8") + " != 0u8") : number(v.type)
    return v.refined ? bind(`${path(v.refined.name)}(${raw})`) : raw
  }
  function put(kind: Numeric, expr: string) {
    const tag = "u" + kind.slice(1)
    const bits = kind.startsWith("i")
      ? expr + ".to_" + tag + "()"
      : kind.startsWith("f")
        ? expr + ".to_bits()"
        : expr
    lines.push(`${bytes}.${tag === "u8" ? "push_byte" : "push_" + tag + "_le"}(${bits})`)
  }
  // Instances move into a table of their own. The bytes keep every other part.
  // An entry has the index of a class, its store and the number of a slot.
  const made = (inside ?? (value.kind === "leaf" ? value : undefined))?.owning ?? []
  const table = made.length ? local() : ""
  const stores = new Map(made.map((name) => [name, local()]))
  // The levels around the value. Each object and array of the host inside this one adds another.
  const level = inside ? local() : ""
  function write(v: Shape, expr: string, depth: number) {
    const outer = peel(v)
    if (outer) {
      const { layer, content } = outer
      const inner = open(layer, content, expr, path)
      return write(content, layer === "Box" ? bind(inner) : inner, depth)
    }
    const source = owning(v) ? "move " + expr : expr
    if (v.kind === "tagged") {
      lines.push(`match ${source} {`)
      for (const [i, arm] of v.variants.entries()) {
        const children: [Shape, string][] = []
        const pattern = variant(arm, (child) => {
          const id = local()
          children.push([child, id])
          return id
        })
        lines.push(`.${pattern} => {`)
        put("u32", i + "u32")
        const inner = depth + (v.union || arm.flat ? 0 : 1) + (arm.grouped ? 1 : 0)
        for (const [child, id] of children) write(child, id, inner)
        lines.push("},")
      }
      lines.push("}")
    } else if (v.kind !== "leaf") {
      // Blood takes a linear part only out of a variable, which the name in a pattern is not.
      const whole = owning(v) ? bind(source) : expr
      for (const field of v.fields) write(field.value, whole + "." + field.name, depth + 1)
    } else if (v.optional) {
      const some = local()
      lines.push(`if ${source} is .Some(${some}) {`, `${bytes}.push_byte(1u8)`)
      write(present(v), some, depth)
      lines.push(`} else { ${bytes}.push_byte(0u8) }`)
    } else if (v.recursive) {
      const args = [source, `mut ${bytes}`, `${inside ? level + " + " : ""}${depth}u32`]
      if (v.owning) args.push("mut " + table, ...v.owning.map((name) => stores.get(name)!))
      lines.push(`${recursive(v, false)}(${args.join(", ")})`)
    } else if (wrapper(v)) {
      write(
        { kind: "leaf", type: "array", element: v.element!, optional: false },
        expr + (v.encoding === "utf16" ? ".units" : ".bytes"),
        depth,
      )
    } else if (v.instance) {
      const { name, optional } = v.instance
      const store = stores.get(name)!
      const item = optional ? local() : expr
      if (optional) lines.push(`if ${source} is .Some(${item}) {`)
      // This byte also tells the host that the collection has as many items as it counts.
      lines.push(`${bytes}.push_byte(1u8)`)
      const parts = [`${owners.indexOf(name)}u64`, store, addState(path(name), name, store, item)]
      for (const part of parts) lines.push(`${table}.push(${part})`)
      if (optional) lines.push(`} else { ${bytes}.push_byte(0u8) }`)
    } else if (v.owning) {
      put("u64", expr + ".len()")
      const item = local()
      if (v.collection === "BTreeMap") lines.push(`while ${expr}.pop_first() is .Some(${item}) {`)
      else lines.push(`for ${item} in ${source}${v.collection ? ".into_entries()" : ""} {`)
      const fields = entry(v)
      for (const [i, field] of fields.entries())
        write(field, v.collection ? `${item}.${i}` : item, depth + 1)
      lines.push("}")
    } else if (v.collection) {
      put("u64", expr + ".len()")
      const fields = entry(v).map((field) => [field, local()] as const)
      lines.push(`${expr}.for_each({ ${fields.map(([, id]) => id).join(", ")} =>`)
      for (const [field, id] of fields) write(field, id, depth + 1)
      lines.push("})")
    } else if (v.element || v.list) {
      // The view of an array in a box has no length.
      const count = v.size ? v.size + "u64" : expr + ".len()"
      put("u64", count)
      if (v.element === "u8") lines.push(`${bytes}.push_bytes(${expr})`)
      else {
        const index = bind("0u64")
        lines.push(`while ${index} < ${count} {`)
        const item = `${expr}[${index}]`
        if (v.list) write(v.list, item, depth + 1)
        else put(v.element!, item)
        lines.push(`${index} += 1u64`, "}")
      }
    } else if (v.type === "str") {
      const text = v.json ? bind(`std.json.encode(${expr})`) : expr
      put("u64", text + ".len")
      lines.push(`${bytes}.push_str(${text})`)
    } else if (v.enumeration) {
      const cases = v.enumeration.variants.map((variant, i) => `.${variant} => ${i}u32`)
      put("u32", `match ${expr} { ${cases.join(", ")} }`)
    } else if (v.date) put("i64", milliseconds(v, expr))
    else if (v.opaque || v.reference) put("u64", expr + ".slot")
    else if (v.type === "bool") put("u8", `if ${expr} { 1u8 } else { 0u8 }`)
    else if (v.type !== "array" && v.type !== "()") put(v.type, expr)
  }
  const type = listType(value, path)
  if (decode) {
    lines.push(`priv fn ${name}(${input}) -> ${type} {`)
    if (!inside) lines.push(`let ${cursor} = 0u64`)
    const out = read(value)
    if (!inside) lines.push(`assert ${cursor} == ${bytes}.len()`)
    lines.push(out)
  } else {
    const arg = local()
    const params = [(table && "move ") + `${arg}: ${type}`]
    if (inside) params.push(`mut ${bytes}: Vec<u8>`, level + ": u32")
    if (table) params.push(`mut ${table}: Vec<u64>`)
    for (const store of stores.values()) params.push(store + ": u64")
    const needs = table && shared ? " needs { BloodJsThread }" : ""
    lines.push(`priv fn ${name}(${params.join(", ")})${inside ? "" : " -> Vec<u8>"}${needs} {`)
    // The host counts the same levels and stops here. A collection needs a byte for each item.
    if (inside)
      lines.push(`if ${level} >= ${maxLevels}u32 {`, `${bytes}.push_byte(0u8)`, "return", "}")
    else lines.push(`let ${bytes} = std.Vec.new<u8>()`)
    write(value, arg, 0)
    if (!inside) lines.push(bytes)
  }
  return [...parts, lines.join("\n    ") + "\n}"].join("\n\n")
}
