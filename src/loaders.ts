import { linuxLibc } from "./targets.js"
import { readFileSync } from "node:fs"
import { isBuiltin } from "node:module"
import {
  binding,
  numeric,
  isOpaque,
  opaqueTypes,
  shape,
  classes,
  constantNames,
  constructorOf,
  exportedNames,
  type BloodFunction,
  type BloodModule,
  type EnumType,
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
  return Object.fromEntries(type.variants.map((name, i) => [name, type.numeric ? i : name]))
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
  const declarations = renderDeclarations(mod, asyncNames, "export declare function ")
  return renderNativePackage(mod.namespace, names, declarations, {
    binary: binaryName,
    ...(hashes && { ...hashes, exports: names }),
    ...(mod.enums && { enums: enumTables(mod) }),
    ...(constants.length && { constants }),
  })
}

export function renderNativePackage(
  namespace: string,
  names: readonly string[],
  declarations: string,
  info: { enums?: EnumTables; constants?: readonly string[] } & (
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
  const functions = names.filter(
    (name) => !info.constants?.includes(name) && !(info.enums && Object.hasOwn(info.enums, name)),
  )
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
  }${constants}${checks}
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

function declaration(type: BloodType): string {
  if (type === "JSReference") return "JSReference"
  if (isOpaque(type)) return opaqueTypes[type]
  if (typeof type === "object") {
    if (type.kind === "option") return declaration(type.inner) + " | null"
    if (type.kind === "callback") {
      const result = declaration(type.result)
      const reply = type.awaited ? `${result} | globalThis.Promise<${result}>` : result
      return `(${type.params.map((t, i) => `arg${i}: ${declaration(t)}`).join(", ")}) => ${reply}`
    }
    if (type.kind === "list") {
      const item = declaration(type.element)
      const values = type.collection?.endsWith("Map")
        ? `{ [key: string]: ${item} }`
        : type.collection
          ? `globalThis.Set<${item}>`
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
  function defaults(type: BloodType): boolean {
    if (typeof type === "string" || type.kind === "callback") return false
    if (type.kind === "option") return defaults(type.inner)
    if (type.kind === "list") return defaults(type.element)
    if (type.kind === "enum" || type.kind === "class") return false
    const fields = type.kind === "tagged" ? type.variants.flatMap((v) => v.fields) : type.fields
    // Visit every field, because each one can contain another type.
    const found = fields.filter((field) => defaults(field.type) || field.fallback).length > 0
    if (found && type.kind !== "tuple") partial.add(type.name)
    return found
  }
  function complete<T extends BloodType>(type: T): T
  function complete(type: BloodType): BloodType {
    if (typeof type === "string" || type.kind === "callback") return type
    if (type.kind === "option") return { ...type, inner: complete(type.inner) }
    if (type.kind === "list") return { ...type, element: complete(type.element) }
    if (type.kind === "enum" || type.kind === "class") return type
    const fields = (values: Parameter[]) =>
      values.map(({ name, type }) => ({ name, type: complete(type) }))
    if (type.kind === "tuple") return { ...type, fields: fields(type.fields) }
    const name = (partial.has(type.name) ? "$" : "") + type.name
    return type.kind === "record"
      ? { ...type, name, fields: fields(type.fields) }
      : { ...type, name, variants: type.variants.map((v) => ({ ...v, fields: fields(v.fields) })) }
  }
  for (const fn of mod.functions) for (const param of fn.params) defaults(param.type)
  return {
    ...mod,
    functions: mod.functions.map((fn) => ({ ...fn, result: complete(fn.result) })),
  }
}

function documentation(fn: BloodFunction, indent = "") {
  const docs = [...(fn.docs ?? [])]
  if (fn.externalElement)
    docs.push("In Node, copy a nonempty result before transferring its backing store.")
  for (const { name, type, mutable } of fn.params)
    if (mutable || (typeof type === "object" && type.kind === "class" && type.mutable))
      docs.push(`Mutates ${name} in place.`)
  if (!docs.length) return ""
  const lines = docs.map((line) => indent + " * " + line.replaceAll("*/", "*\\/"))
  return indent + "/**\n" + lines.join("\n") + "\n" + indent + " */\n"
}

function signature(fn: BloodFunction, async = false) {
  const required = fn.params.findLastIndex((p) => !p.fallback)
  const args = fn.params.map(({ name, type, fallback }, i) => {
    const text =
      type === "FilePath" ? "string | globalThis.Uint8Array | globalThis.URL" : declaration(type)
    if (i > required) return `${name}?: ${text}`
    return `${name}: ${text}${fallback ? " | undefined" : ""}`
  })
  if (fn.member?.external && fn.member.kind === "method")
    args.unshift("$handle: " + fn.member.owner)
  if (async) args.push("$signal?: globalThis.AbortSignal")
  return "(" + args.join(", ") + ")"
}

function members(mod: BloodModule, owner: string) {
  return mod.functions.filter((fn) => fn.member?.owner === owner)
}

function memberResult(fn: BloodFunction) {
  const result = declaration(fn.result)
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
  methods: BloodFunction[],
  owner: string,
  indent: string,
  asyncNames?: ReadonlySet<string>,
) {
  const pad = indent + "  "
  const fields = methods.map((fn) => {
    const member = fn.member!
    const factory = member.kind === "new"
    const name = factory ? "" : member.name
    return `${documentation(fn, pad)}${pad}${name}${memberSignature(fn, asyncNames)}\n`
  })
  return `{\n${fields.join("")}${pad}dispose($handle: ${owner}): void\n${indent}}\n`
}

function declarations(mod: BloodModule, wasm = false, asyncNames?: ReadonlySet<string>) {
  mod = completeResults(mod)
  const types = new Map<string, string>()
  if (mod.references)
    types.set(
      "JSReference",
      "declare const $reference: unique symbol\nexport interface JSReference<T = unknown> { readonly [$reference]: T }\n",
    )
  function collect(type: BloodType) {
    if (typeof type === "string" && type.includes("std.json.Value"))
      types.set(
        "$JsonValue",
        "export type $JsonValue = null | boolean | number | string | $JsonValue[] | { [key: string]: $JsonValue }\n",
      )
    if (typeof type === "string" || type.kind === "callback" || type.kind === "class") return
    if (type.kind === "option") return collect(type.inner)
    if (type.kind === "list") {
      collect(type.element)
      return
    }
    if (type.kind === "tagged") {
      const cases = type.variants.map(({ name, named, fields }) => {
        const tag = "tag: " + JSON.stringify(name)
        if (!fields.length) return type.union ? "null" : `{ ${tag}; value?: never }`
        for (const field of fields) collect(field.type)
        const values = fields.map((f) => declaration(f.type))
        const data = named
          ? "{ " + fields.map((f, i) => f.name + ": " + values[i]).join("; ") + " }"
          : fields.length === 1
            ? values[0]
            : "[" + values.join(", ") + "]"
        return type.union ? data : `{ ${tag}; value: ${data} }`
      })
      types.set(type.name, `export type ${type.name} = ${cases.join(" | ")}\n`)
      return
    }
    if (type.kind === "enum") {
      types.set(
        type.name,
        `export type ${type.name} = ${Object.values(enumTable(type))
          .map((v) => JSON.stringify(v))
          .join(" | ")}\n`,
      )
      return
    }
    for (const field of type.fields) collect(field.type)
    if (type.kind === "record") {
      types.set(
        type.name,
        `export interface ${type.name} {\n${type.fields.map((f) => `  ${f.name}${f.fallback ? "?" : ""}: ${declaration(f.type)}${f.fallback ? " | undefined" : ""}\n`).join("")}}\n`,
      )
    }
  }
  for (const type of mod.enums ?? []) collect(type)
  for (const fn of mod.functions) {
    fn.params.forEach((p) => collect(p.type))
    collect(fn.result)
  }
  for (const type of classes(mod)) {
    const { name: owner } = type
    const group = members(mod, owner)
    if (type.external) {
      const brand = `$external${owner}`
      types.set(
        owner,
        `declare const ${brand}: unique symbol\nexport interface ${owner} { readonly [${brand}]: true }\n` +
          (wasm
            ? ""
            : `export declare const ${owner}: ${externalFactory(group, owner, "", asyncNames)}`),
      )
      continue
    }
    const methods = group.flatMap((fn) => {
      const member = fn.member!
      if (member.access === "get")
        return [`${documentation(fn, "  ")}  get ${member.name}(): ${declaration(fn.result)}`]
      if (member.access === "set")
        return [`${documentation(fn, "  ")}  set ${member.name}${signature(fn)}`]
      if (member.kind === "method")
        return [`${documentation(fn, "  ")}  ${member.name}${memberSignature(fn, asyncNames)}`]
      if (wasm) return []
      if (member.kind === "new") return [`${documentation(fn, "  ")}  constructor${signature(fn)}`]
      return [`${documentation(fn, "  ")}  static ${member.name}${memberSignature(fn, asyncNames)}`]
    })
    if (!wasm && constructorOf(mod, type) < 0) methods.unshift("  private constructor()")
    methods.push("  dispose(): void", "  [globalThis.Symbol.dispose](): void")
    const step = group.find((fn) => fn.member!.iterator)
    let base = ""
    if (step && asyncNames?.has(step.name))
      methods.push("  [globalThis.Symbol.asyncIterator](): this")
    else if (step)
      base = ` extends globalThis.IteratorObject<${iteratorItem(declaration(step.result))}, undefined, unknown>`
    types.set(
      owner,
      wasm
        ? `export interface ${owner}${base} {\n${methods.join("\n")}\n}\n`
        : (base && `export interface ${owner}${base} {}\n`) +
            `export declare class ${owner} {\n${methods.join("\n")}\n}\n`,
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
    if (type.external) return `  readonly ${owner}: ${externalFactory(group, owner, "  ")}`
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
    if (constructorOf(mod, type) >= 0) return `  readonly ${owner}: ${body}\n`
    // An abstract signature allows instanceof but no new.
    const sealed = `abstract new (...args: never) => ${owner}`
    return `  readonly ${owner}: ${statics.length ? `(${sealed}) & ${body}` : sealed}\n`
  })
  const declared = prefix.startsWith("export") ? declarations(mod, false, asyncNames) : undefined
  const promise = declared?.types.has("Promise") ? "globalThis.Promise" : "Promise"
  const constant = declared ? "export declare const " : "  readonly "
  return (
    (declared?.text ?? constructors.join("")) +
    (mod.enums ?? [])
      .map((type) => {
        const fields = Object.entries(enumTable(type)).map(
          ([key, value]) => `readonly ${key}: ${JSON.stringify(value)}`,
        )
        return `${constant}${type.name}: { ${fields.join("; ")} }\n`
      })
      .join("") +
    (mod.references
      ? `${prefix}createReference<T>(value: T): JSReference<T>\n${prefix}getReference<T>(handle: JSReference<T>): T\n${prefix}disposeReference(handle: JSReference): void\n`
      : "") +
    mod.functions
      .filter((fn) => !fn.member)
      .map((fn) => {
        const ret = declaration(fn.result)
        const docs = documentation(fn, declared ? "" : "  ")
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
  // Blood evaluates every default, so the runtime only needs to know which values have one.
  const functions = JSON.stringify(mod.functions.map(binding), (key, value) =>
    key === "fallback" ? true : value,
  )
  const declared = declarations(mod, true)
  const bindings = declared.types.has("Bindings") ? "$Bindings" : "Bindings"
  return {
    "package.json": JSON.stringify(manifest, null, 2) + "\n",
    "index.js": `import { instantiateModule } from "./runtime.js"
export const url = new URL(${JSON.stringify("./" + binary)}, import.meta.url)
export function instantiate(bytes) {
  return instantiateModule(bytes, ${functions}, ${JSON.stringify(classes(mod))}, ${JSON.stringify(enumTables(mod))}, ${!!mod.references})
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
