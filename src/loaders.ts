import { linuxLibc } from "./targets.js"
import { readFileSync } from "node:fs"
import { isBuiltin } from "node:module"
import {
  binding,
  enumKeys,
  groups,
  nameOf,
  numeric,
  isNumeric,
  isOpaque,
  layouts,
  opaqueTypes,
  plainName,
  shape,
  classes,
  constantNames,
  constructorOf,
  disposerOf,
  exportedNames,
  type BloodFunction,
  type BloodModule,
  type EnumType,
  type RecordType,
  type TaggedType,
  type ClassType,
  type RecursiveType,
  type BloodType,
  type Parameter,
} from "./types.js"

export function packageName(namespace: string): string {
  const name = namespace.toLowerCase()
  if (
    name.startsWith("_") ||
    isBuiltin(name) ||
    name === "node_modules" ||
    name === "favicon.ico"
  ) {
    return "blood-" + name
  }
  return name
}

export type EnumTables = Record<string, Record<string, string | number>>

function enumTable(type: EnumType): Record<string, string | number> {
  return Object.fromEntries(
    enumKeys(type).map((key, i) => [key, type.numbers?.[i] ?? type.variants[i]!]),
  )
}

function enumTables(mod: BloodModule): EnumTables {
  return Object.fromEntries((mod.enums ?? []).map((type) => [type.name, enumTable(type)]))
}

export function renderLoaders(
  mod: BloodModule,
  asyncNames: ReadonlySet<string>,
  binaryName: string,
  hashes?: { sourceHash: string; sha256: string },
): Record<string, string> {
  const names = exportedNames(mod)
  const constants = constantNames(mod)
  const held = Array.from(groups(mod), ([name, functions]) => [
    name,
    functions.map(({ key }) => key),
  ])
  const declarations = renderDeclarations(mod, asyncNames, "export declare function ")
  return renderNativePackage(mod.namespace, names, declarations, {
    binary: binaryName,
    ...(hashes && { ...hashes, exports: names }),
    ...(mod.enums && { enums: enumTables(mod) }),
    ...(constants.length && { constants }),
    ...(held.length && { groups: Object.fromEntries(held) }),
  })
}

export function renderNativePackage(
  namespace: string,
  names: readonly string[],
  declarations: string,
  info: {
    enums?: EnumTables
    constants?: readonly string[]
    // The functions of the types that are no class.
    groups?: Record<string, readonly string[]>
  } & (
    | { binary: string; sourceHash?: string; sha256?: string; exports?: readonly string[] }
    | { binaries: Record<string, string> }
  ),
): Record<string, string> {
  const single = "binary" in info
  const binaries = single ? [info.binary] : Object.values(info.binaries)
  const select = single
    ? `const file = ${JSON.stringify(info.binary)}`
    : `const binaries = ${JSON.stringify(info.binaries)}
const libc = process.platform === "linux"
  ? "-" + (${linuxLibc.toString()})(process.report?.getReport?.())
  : ""
const target = host + libc
const file = Object.hasOwn(binaries, target) ? binaries[target] : undefined
if (!file) {
  const error = new Error("No native build for " + target + ". Available builds: " + Object.keys(binaries).join(", ") + ". Include this host with blood-js artifacts.")
  error.code = "ERR_BLOOD_BINARY"
  throw error
}`
  const others = new Set([
    ...(info.constants ?? []),
    ...Object.keys(info.enums ?? {}),
    ...Object.keys(info.groups ?? {}),
  ])
  const functions = names.filter((name) => !others.has(name))
  const constants = info.constants
    ? `
  for (const name of ${JSON.stringify(info.constants)}) {
    const value = addon[name]
    if (!Object.hasOwn(addon, name) || typeof value === "function") {
      throw new Error("Missing native constant " + name + ".")
    }
    Object.defineProperty(exports, name, { value, enumerable: true })
  }`
    : ""
  const checks = info.enums
    ? `
  for (const [name, expected] of ${JSON.stringify(Object.entries(info.enums))}) {
    const value = addon[name]
    if (!Object.hasOwn(addon, name) || !value || typeof value !== "object" ||
        !Object.isFrozen(value) || Object.keys(value).length !== Object.keys(expected).length ||
        !Object.entries(expected).every(([key, item]) => Object.hasOwn(value, key) && value[key] === item)) {
      throw new Error("Missing or incompatible native enum " + name + ".")
    }
    Object.defineProperty(exports, name, { value, enumerable: true })
  }`
    : ""
  const objects = info.groups
    ? `
  for (const [name, keys] of ${JSON.stringify(Object.entries(info.groups))}) {
    const value = addon[name]
    if (!Object.hasOwn(addon, name) || !value || typeof value !== "object" ||
        !keys.every((key) => Object.hasOwn(value, key) && typeof value[key] === "function")) {
      throw new Error("Missing native functions of " + name + ".")
    }
    if (!Object.hasOwn(exports, name)) exports[name] = value
  }`
    : ""
  const cjs = `"use strict"
const host = process.platform + "-" + process.arch
${select}
try {
  const path = require("node:path").join(__dirname, file)
  if (!require("node:fs").statSync(path).isFile()) throw new Error("Expected a native file.")
  const addon = require(path)
  for (const name of ${JSON.stringify(functions)}) {
    if (!Object.hasOwn(addon, name) || typeof addon[name] !== "function") {
      throw new Error("Missing native function " + name + ".")
    }
    exports[name] = addon[name]
  }${constants}${checks}${objects}
} catch (cause) {
  const error = new Error("Cannot load " + file + " on " + host + ". Rebuild the addon for this host with blood-js build.", { cause })
  error.code = "ERR_BLOOD_BINARY"
  throw error
}
`

  const esm = renderEsm(names)
  const manifest = {
    name: packageName(namespace),
    version: "0.0.0",
    type: "module",
    main: "./index.cjs",
    types: "./index.d.ts",
    exports: {
      ".": {
        import: { types: "./index.d.ts", default: "./index.js" },
        require: { types: "./index.d.cts", default: "./index.cjs" },
      },
    },
    files: ["index.js", "index.cjs", "index.d.ts", "index.d.cts", ...binaries],
    bloodJs: info,
  }
  return {
    "index.js": esm,
    "index.cjs": cjs,
    "index.d.ts": declarations,
    "index.d.cts": declarations,
    "package.json": JSON.stringify(manifest, null, 2) + "\n",
  }
}

// A longer array is an ordinary array in TypeScript, because its tuple would be hard to read.
const maxTupleItems = 8

function declaration(type: BloodType): string {
  if (type === "JSReference") return "JSReference"
  if (isOpaque(type)) return opaqueTypes[type]
  if (typeof type === "object") {
    if (type.kind === "option") return declaration(type.inner) + " | null"
    if (type.kind === "box") return declaration(type.inner)
    if (type.kind === "callback") {
      const result = declaration(type.result)
      const reply = type.awaited ? `${result} | globalThis.Promise<${result}>` : result
      return `(${type.params.map((t, i) => `arg${i}: ${declaration(t)}`).join(", ")}) => ${reply}`
    }
    if (type.kind === "list") {
      const { element, size, collection } = type
      const item = declaration(element)
      const values = collection?.endsWith("Map")
        ? `{ [key: string]: ${item} }`
        : collection
          ? `globalThis.Set<${item}>`
          : size && isNumeric(element)
            ? "globalThis." + numeric[element][1]
            : size && size <= maxTupleItems
              ? `[${Array(size).fill(item).join(", ")}]`
              : (item.endsWith(" | null") ? "(" + item + ")" : item) + "[]"
      return values + (type.optional ? " | null" : "")
    }
    if (type.kind === "tuple")
      return "[" + type.fields.map((f) => declaration(f.type)).join(", ") + "]"
    return type.name + (type.kind === "class" && type.optional ? " | null" : "")
  }
  const value = shape(type)
  if (value.kind !== "leaf") throw new TypeError("Expected a simple value.")
  if (value.date) return value.optional ? "globalThis.Date | null" : "globalThis.Date"
  if (value.view) return "globalThis." + value.view
  if (value.encoding) return "string"
  const t = value.type
  const js = value.json
    ? (value.json.element === "std.json.Value"
        ? "$JsonValue"
        : value.json.element === "str"
          ? "string"
          : "boolean") + "[]".repeat(value.json.depth)
    : t === "array"
      ? "globalThis." + numeric[value.element!][1]
      : t === "str"
        ? "string"
        : t === "bool"
          ? "boolean"
          : t === "()"
            ? "void"
            : t === "i64" || t === "u64"
              ? "bigint"
              : "number"
  return js + (value.optional ? " | null" : "")
}

// An argument can leave out the fields that have a default, but a result contains all of them.
// A type that is used for both needs a second name for its results.
function completeResults(mod: BloodModule): BloodModule {
  const partial = new Set<string>()
  const visited = new Set<RecursiveType>()
  function defaults(type: BloodType): boolean {
    if (typeof type === "string") return false
    if (type.kind === "callback") return defaults(type.result)
    if (type.kind === "option" || type.kind === "box") return defaults(type.inner)
    if (type.kind === "list") return defaults(type.element)
    if (type.kind === "enum" || type.kind === "refined" || type.kind === "class") return false
    if (type.kind === "recursive") {
      if (!visited.has(type)) {
        visited.add(type)
        defaults(type.definition)
      }
      return partial.has(type.name)
    }
    const fields = type.kind === "tagged" ? type.variants.flatMap((v) => v.fields) : type.fields
    // Visit every field, because each one can contain another type.
    const found = fields.filter((field) => defaults(field.type) || field.fallback).length > 0
    if (found && type.kind !== "tuple") partial.add(type.name)
    return found
  }
  const completed = new Map<RecursiveType, RecursiveType>()
  function complete<T extends BloodType>(type: T): T
  function complete(type: BloodType): BloodType {
    if (typeof type === "string") return type
    // Blood supplies the arguments of a callback, and JavaScript supplies its result.
    if (type.kind === "callback") return { ...type, params: type.params.map(complete) }
    if (type.kind === "option" || type.kind === "box")
      return { ...type, inner: complete(type.inner) }
    if (type.kind === "list") return { ...type, element: complete(type.element) }
    if (type.kind === "enum" || type.kind === "refined" || type.kind === "class") return type
    if (type.kind === "recursive") {
      let known = completed.get(type)
      if (!known) {
        known = { ...type }
        completed.set(type, known)
        known.definition = complete(type.definition)
        known.name = known.definition.name
      }
      return known
    }
    const fields = (values: Parameter[]) =>
      values.map((field) => ({
        name: field.name,
        bloodName: nameOf(field, true),
        type: complete(field.type),
        ...(field.declared && { declared: field.declared }),
      }))
    if (type.kind === "tuple") return { ...type, fields: fields(type.fields) }
    const name = (partial.has(type.name) ? "$" : "") + type.name
    const own = { ...type, name, bloodName: nameOf(type, true) }
    return own.kind === "record"
      ? { ...own, fields: fields(own.fields) }
      : { ...own, variants: own.variants.map((v) => ({ ...v, fields: fields(v.fields) })) }
  }
  // A type that contains itself can only tell once the types inside it have been visited.
  for (let found = -1; found < partial.size; visited.clear()) {
    found = partial.size
    for (const fn of mod.functions) for (const param of fn.params) defaults(param.type)
  }
  return {
    ...mod,
    functions: mod.functions.map((fn) => ({
      ...fn,
      params: fn.params.map((param) =>
        typeof param.type === "object" && param.type.kind === "callback"
          ? { ...param, type: complete(param.type) }
          : param,
      ),
      result: complete(fn.result),
      ...(fn.errors && {
        errors: fn.errors.map((error) => ({
          ...error,
          ...(error.fault && { fault: complete(error.fault) }),
        })),
      }),
    })),
  }
}

// The documentation of a type or its member, by the names in Blood.
function docsOf(mod: BloodModule, ...path: Parameters<typeof nameOf>[0][]) {
  return mod.docs?.get(path.map((part) => plainName(nameOf(part, true))).join(".")) ?? []
}

function propertyName(name: string) {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)
}

function comment(lines: string[], indent = "") {
  if (!lines.length) return ""
  const text = lines.map((line) => `${indent} * ${line.replaceAll("*/", "*\\/")}`.trimEnd())
  return [indent + "/**", ...text, indent + " */\n"].join("\n")
}

// Editors only show a comment that starts on its own line.
function objectType(
  members: { docs: string[]; text: string }[],
  indent = "",
  open = members.some((member) => member.docs.length),
) {
  if (!open) return `{ ${members.map((member) => member.text).join("; ")} }`
  const pad = indent + "  "
  const lines = members.map(({ docs, text }) => `${comment(docs, pad)}${pad}${text}\n`)
  return `{\n${lines.join("")}${indent}}`
}

// A tag such as `@deprecated` takes every line that follows it.
function insertBeforeTags(docs: string[], lines: string[]) {
  const tag = docs.findIndex((line) => line.startsWith("@"))
  const end = tag < 0 ? docs.length : tag
  return [...docs.slice(0, end), ...lines, ...docs.slice(end)]
}

// The documentation of a named type. Editors show no comment on a variant, so list the variants. A
// transparent struct stands for its field.
function typeComment(
  mod: BloodModule,
  type: RecordType | EnumType | TaggedType | ClassType,
  variants: { name: string; label: string }[] = [],
  indent?: string,
) {
  const docs = [...docsOf(mod, type)]
  if (type.name.startsWith("$"))
    docs.unshift(`\`${type.name.slice(1)}\` as Blood returns it, with every field.`)
  const field = type.kind === "record" && type.transparent ? docsOf(mod, type, type.fields[0]!) : []
  const items = variants.flatMap((variant) =>
    docsOf(mod, type, variant)
      // A tag would apply to the whole type.
      .map((line) => line.replace(/(^|\s)@(?=\S)/g, "$1\\@"))
      .map((line, i) => (i ? "  " : `- \`${variant.label}\`: `) + line),
  )
  return comment(insertBeforeTags(docs, [...field, ...items]), indent)
}

function functionDocs(fn: BloodFunction) {
  const notes: string[] = []
  if (fn.externalElement)
    notes.push("In Node, copy a nonempty result before transferring its backing store.")
  if (fn.member?.move && !fn.member.dispose)
    notes.push(`Disposes of ${fn.member.external ? "$handle" : "this instance"}.`)
  for (const { name, type, mutable } of fn.params) {
    const instance = typeof type === "object" && type.kind === "class" ? type : undefined
    if (mutable || instance?.mutable) notes.push(`Mutates ${name} in place.`)
    if (instance?.move) notes.push(`Disposes of ${name}.`)
  }
  for (const condition of fn.requires ?? []) notes.push(`Requires \`${condition}\`.`)
  const docs = insertBeforeTags(fn.docs ?? [], notes)
  if (!docs.some((line) => /^@throws\b/.test(line)))
    for (const { fault } of fn.errors ?? []) if (fault) docs.push(`@throws {${fault.name}}`)
  return docs
}

function documentation(fn: BloodFunction, indent = "") {
  return comment(functionDocs(fn), indent)
}

function signature(fn: BloodFunction, async = false) {
  const required = fn.params.findLastIndex((p) => !p.fallback)
  const args = fn.params.map(({ name, type, fallback, declared }, i) => {
    const text =
      declared ??
      (type === "FilePath" ? "string | globalThis.Uint8Array | globalThis.URL" : declaration(type))
    if (i > required) return `${name}?: ${text}`
    return `${name}: ${text}${fallback ? " | undefined" : ""}`
  })
  if (fn.member?.external && fn.member.kind === "method")
    args.unshift("$handle: " + fn.member.owner)
  if (async) args.push("$signal?: globalThis.AbortSignal")
  return (fn.template ? `<${fn.template}>` : "") + "(" + args.join(", ") + ")"
}

function resultType(fn: BloodFunction) {
  return fn.declared ?? declaration(fn.result)
}

function members(mod: BloodModule, owner: string) {
  return mod.functions.filter((fn) => fn.member?.owner === owner && !fn.member.dispose)
}

function disposal(mod: BloodModule, type: ClassType, indent: string) {
  const fn = mod.functions[disposerOf(mod, type)]
  const handle = type.external ? "$handle: " + type.name : ""
  return `${fn ? documentation(fn, indent) : ""}${indent}dispose(${handle}): void`
}

function memberResult(fn: BloodFunction) {
  const result = fn.member?.chain ? "this" : resultType(fn)
  return fn.member?.iterator
    ? `globalThis.IteratorResult<${iteratorItem(result)}, undefined>`
    : result
}

// The type of an optional result always ends with null, which marks the end here.
function iteratorItem(result: string) {
  return result.replace(/ \| null$/, "")
}

function memberSignature(fn: BloodFunction, asyncNames?: ReadonlySet<string>) {
  const async = asyncNames?.has(fn.name)
  const result = memberResult(fn)
  return `${signature(fn, async)}: ${async ? `globalThis.Promise<${result}>` : result}`
}

function externalFactory(
  mod: BloodModule,
  type: ClassType,
  indent: string,
  asyncNames?: ReadonlySet<string>,
) {
  const pad = indent + "  "
  const fields = members(mod, type.name).map((fn) => {
    const member = fn.member!
    const factory = member.kind === "new"
    const name = factory ? "" : member.name
    return `${documentation(fn, pad)}${pad}${name}${memberSignature(fn, asyncNames)}\n`
  })
  return `{\n${fields.join("")}${disposal(mod, type, pad)}\n${indent}}\n`
}

function declarations(mod: BloodModule, wasm = false, asyncNames?: ReadonlySet<string>) {
  mod = completeResults(mod)
  const types = new Map<string, string>()
  if (mod.references)
    types.set(
      "JSReference",
      "declare const $reference: unique symbol\nexport interface JSReference<T = unknown> { readonly [$reference]: T }\n",
    )
  // An error names its variant in `code` instead of `tag`.
  function collect(type: BloodType, key: "tag" | "code" = "tag") {
    if (typeof type === "string" && type.includes("std.json.Value"))
      types.set(
        "$JsonValue",
        "export type $JsonValue = null | boolean | number | string | $JsonValue[] | { [key: string]: $JsonValue }\n",
      )
    if (typeof type === "string" || type.kind === "class") return
    if (type.kind === "callback") {
      for (const part of [...type.params, type.result]) collect(part)
      return
    }
    if (type.kind === "option" || type.kind === "box") return collect(type.inner)
    if (type.kind === "list") return collect(type.element)
    if (type.kind === "recursive") {
      if (types.has(type.name)) return
      types.set(type.name, "")
      return collect(type.definition)
    }
    if (type.kind === "tagged") {
      const cases = type.variants.map((variant) => {
        const { named, fields, flat } = variant
        const name = nameOf(variant, true)
        const label = JSON.stringify(variant.name)
        const tag = `${propertyName(type.tag ?? key)}: ${label}`
        if (!fields.length) {
          const text = type.union ? "null" : `{ ${tag}${flat ? "" : "; value?: never"} }`
          return { name, label: type.union ? "null" : label, text }
        }
        for (const field of fields) collect(field.type)
        const values = fields.map((f) => f.declared ?? declaration(f.type))
        const properties = fields.map((f, i) => ({
          docs: docsOf(mod, type, variant, f),
          text: `${propertyName(f.name)}: ${values[i]}`,
        }))
        if (flat) return { name, label, text: objectType([{ docs: [], text: tag }, ...properties]) }
        const data = named
          ? objectType(properties)
          : fields.length === 1
            ? values[0]!
            : "[" + values.join(", ") + "]"
        return type.union
          ? { name, label: data, text: data }
          : { name, label, text: `{ ${tag}; value: ${data} }` }
      })
      let text = cases.map((c) => c.text).join(" | ")
      if (key === "code") {
        const classes = type.variants.map((v) => "globalThis." + (v.error ?? "Error"))
        text =
          new Set(classes).size > 1
            ? cases.map((c, i) => `(${classes[i]} & ${c.text})`).join(" | ")
            : `${classes[0]} & (${text})`
      }
      types.set(type.name, `${typeComment(mod, type, cases)}export type ${type.name} = ${text}\n`)
      return
    }
    if (type.kind === "enum") {
      const exported = mod.enums?.some(({ name }) => name === type.name)
      const values = Object.entries(enumTable(type)).map(([name, value]) => ({
        name,
        label: exported ? `${type.name}.${name}` : JSON.stringify(value),
        text: JSON.stringify(value),
      }))
      types.set(
        type.name,
        `${typeComment(mod, type, values)}export type ${type.name} = ${values.map((v) => v.text).join(" | ")}\n`,
      )
      return
    }
    if (type.kind === "refined") {
      const docs = insertBeforeTags(docsOf(mod, type), [`Must satisfy \`${type.rule}\`.`])
      types.set(type.name, `${comment(docs)}export type ${type.name} = ${declaration(type.base)}\n`)
      return
    }
    for (const field of type.fields) collect(field.type)
    if (type.kind === "record" && type.transparent) {
      const [{ type: content, declared }] = type.fields as [Parameter]
      const text = declared ?? declaration(content)
      types.set(type.name, `${typeComment(mod, type)}export type ${type.name} = ${text}\n`)
    } else if (type.kind === "record") {
      const fields = type.fields.map((f) => {
        const docs = comment(docsOf(mod, type, f), "  ")
        const [mark, missing] = f.fallback ? ["?", " | undefined"] : ["", ""]
        const text = f.declared ?? declaration(f.type)
        return `${docs}  ${propertyName(f.name)}${mark}: ${text}${missing}\n`
      })
      types.set(
        type.name,
        `${typeComment(mod, type)}export interface ${type.name} {\n${fields.join("")}}\n`,
      )
    }
  }
  for (const type of mod.enums ?? []) collect(type)
  for (const fn of mod.functions) {
    fn.params.forEach((p) => collect(p.type))
    collect(fn.result)
    for (const { fault } of fn.errors ?? []) if (fault) collect(fault, "code")
  }
  for (const type of classes(mod)) {
    const { name: owner } = type
    const group = members(mod, owner)
    if (type.external) {
      const brand = `$external${owner}`
      types.set(
        owner,
        `declare const ${brand}: unique symbol\n${typeComment(mod, type)}export interface ${owner} { readonly [${brand}]: true }\n` +
          (wasm
            ? ""
            : `export declare const ${owner}: ${externalFactory(mod, type, "", asyncNames)}`),
      )
      continue
    }
    const methods = group.flatMap((fn) => {
      const member = fn.member!
      if (member.access === "get")
        return [`${documentation(fn, "  ")}  get ${member.name}(): ${resultType(fn)}`]
      if (member.access === "set")
        return [`${documentation(fn, "  ")}  set ${member.name}${signature(fn)}`]
      if (member.kind === "method")
        return [`${documentation(fn, "  ")}  ${member.name}${memberSignature(fn, asyncNames)}`]
      if (wasm) return []
      if (member.kind === "new") return [`${documentation(fn, "  ")}  constructor${signature(fn)}`]
      return [`${documentation(fn, "  ")}  static ${member.name}${memberSignature(fn, asyncNames)}`]
    })
    if (!wasm && constructorOf(mod, type) < 0) methods.unshift("  private constructor()")
    methods.push(disposal(mod, type, "  "), "  [globalThis.Symbol.dispose](): void")
    const step = group.find((fn) => fn.member!.iterator)
    let base = ""
    if (step && asyncNames?.has(step.name))
      methods.push("  [globalThis.Symbol.asyncIterator](): this")
    else if (step)
      base = ` extends globalThis.IteratorObject<${iteratorItem(resultType(step))}, undefined, unknown>`
    types.set(
      owner,
      wasm
        ? `${typeComment(mod, type)}export interface ${owner}${base} {\n${methods.join("\n")}\n}\n`
        : (base && `export interface ${owner}${base} {}\n`) +
            `${typeComment(mod, type)}export declare class ${owner} {\n${methods.join("\n")}\n}\n`,
    )
  }
  const disposable = classes(mod).some((type) => !type.external)
  const text =
    (disposable ? '/// <reference lib="esnext.disposable" />\n' : "") + [...types.values()].join("")
  return { text, types }
}

export function renderDeclarations(
  mod: BloodModule,
  asyncNames: ReadonlySet<string>,
  prefix: string,
) {
  mod = completeResults(mod)
  const constructors = classes(mod).map((type) => {
    const { name: owner } = type
    const group = members(mod, owner)
    const open = `${typeComment(mod, type, [], "  ")}  readonly ${owner}: `
    if (type.external) return open + externalFactory(mod, type, "  ")
    const statics = group.flatMap((fn) => {
      const member = fn.member!
      if (member.kind === "method") return []
      return [
        member.kind === "new"
          ? `${documentation(fn, "    ")}    new ${signature(fn)}: ${owner}`
          : `${documentation(fn, "    ")}    ${member.name}${signature(fn)}: ${memberResult(fn)}`,
      ]
    })
    const body = `{\n${statics.join("\n")}\n  }`
    if (constructorOf(mod, type) >= 0) return `${open}${body}\n`
    // An abstract signature allows instanceof but no new.
    const sealed = `abstract new (...args: never) => ${owner}`
    return `${open}${statics.length ? `(${sealed}) & ${body}` : sealed}\n`
  })
  const declared = prefix.startsWith("export") ? declarations(mod, false, asyncNames) : undefined
  const promise = declared?.types.has("Promise") ? "globalThis.Promise" : "Promise"
  const constant = declared ? "export declare const " : "  readonly "
  const indent = declared ? "" : "  "
  const held = groups(mod)
  const functionsOf = (owner: string) =>
    (held.get(owner) ?? []).map(({ key, index }) => {
      const fn = mod.functions[index]!
      // `new` on its own would declare a constructor.
      const text = (key === "new" ? '"new"' : key) + memberSignature(fn, asyncNames)
      return { docs: functionDocs(fn), text }
    })
  return (
    (declared?.text ?? constructors.join("")) +
    (mod.enums ?? [])
      .map((type) => {
        const fields = Object.entries(enumTable(type)).map(([key, value]) => ({
          docs: docsOf(mod, type, { name: key }),
          text: `readonly ${key}: ${JSON.stringify(value)}`,
        }))
        const docs = declared ? "" : typeComment(mod, type, [], "  ")
        const all = [...fields, ...functionsOf(type.name)]
        return `${docs}${constant}${type.name}: ${objectType(all, indent, held.has(type.name) || undefined)}\n`
      })
      .join("") +
    Array.from(held, ([name, [first]]) => {
      if (mod.enums?.some((type) => type.name === name)) return ""
      const [bloodName] = nameOf(mod.functions[first!.index]!, true).split(".") as [string]
      // The type has the documentation already, unless it only holds functions.
      const docs = declared?.types.has(name) ? [] : docsOf(mod, { name, bloodName })
      return `${comment(docs, indent)}${constant}${name}: ${objectType(functionsOf(name), indent, true)}\n`
    }).join("") +
    (mod.references
      ? `${prefix}createReference<T>(value: T): JSReference<T>\n${prefix}getReference<T>(handle: JSReference<T>): T\n${prefix}disposeReference(handle: JSReference): void\n`
      : "") +
    mod.functions
      .filter((fn) => !fn.member && !fn.name.includes("."))
      .map((fn) => {
        const ret = resultType(fn)
        const docs = documentation(fn, indent)
        if (fn.constant) return `${docs}${constant}${fn.name}: ${ret}\n`
        const out = asyncNames.has(fn.name) ? `${promise}<${ret}>` : ret
        return `${docs}${prefix}${fn.name}${signature(fn, asyncNames.has(fn.name))}: ${out}\n`
      })
      .join("")
  )
}

export function renderEsm(names: readonly string[], loader = "./index.cjs") {
  // The $ prefix cannot collide with a public Blood function name.
  return `import { createRequire as $createRequire } from "node:module"
const $addon = $createRequire(import.meta.url)(${JSON.stringify(loader)})
${names.map((name) => `export const ${name} = $addon.${name}\n`).join("")}`
}

export function renderWasmLoaders(mod: BloodModule, binary: string): Record<string, string> {
  const manifest = {
    name: packageName(mod.namespace) + "-wasm",
    version: "0.0.0",
    type: "module",
    types: "./index.d.ts",
    exports: { ".": { types: "./index.d.ts", import: "./index.js" } },
    files: ["index.js", "index.d.ts", "runtime.js", binary],
    bloodJs: { binary },
  }
  const functions = JSON.stringify(mod.functions.map((fn) => binding(fn)))
  const known = layouts(mod)
  const recursive = Object.keys(known).length ? ", " + JSON.stringify(known) : ""
  const declared = declarations(mod, true)
  const bindings = declared.types.has("Bindings") ? "$Bindings" : "Bindings"
  return {
    "package.json": JSON.stringify(manifest, null, 2) + "\n",
    "index.js": `import { instantiateModule } from "./runtime.js"
export const url = new URL(${JSON.stringify("./" + binary)}, import.meta.url)
export function instantiate(bytes) {
  return instantiateModule(bytes, ${functions}, ${JSON.stringify(classes(mod))}, ${JSON.stringify(enumTables(mod))}, ${!!mod.references}${recursive})
}
`,
    "runtime.js": readFileSync(new URL("./browser.js", import.meta.url), "utf8"),
    "index.d.ts": `${declared.text}export interface ${bindings} {
${renderDeclarations(mod, new Set(), "  ")}}
export declare const url: globalThis.URL
export declare function instantiate(bytes: globalThis.ArrayBuffer | globalThis.Uint8Array<globalThis.ArrayBuffer>): globalThis.Promise<${bindings}>
`,
  }
}
