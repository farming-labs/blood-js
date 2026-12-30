import { readFileSync } from "node:fs"
import { isBuiltin } from "node:module"
import { baseType, isOption, type BloodModule, type BloodType, type PlainType } from "./types.js"

const types = {
  i32: "number",
  u32: "number",
  f32: "number",
  f64: "number",
  i64: "bigint",
  u64: "bigint",
  bool: "boolean",
  str: "string",
  "[u8]": "Uint8Array",
  "Vec<u8>": "Uint8Array",
  "()": "void",
} satisfies Record<PlainType, string>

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

export function renderLoaders(
  mod: BloodModule,
  asyncNames: ReadonlySet<string>,
  binaryName: string,
): Record<string, string> {
  const names = mod.functions.map((fn) => fn.name)
  const declarations = renderDeclarations(mod, asyncNames, "export declare function ")

  const cjs = `"use strict"
const file = ${JSON.stringify(binaryName)}
try {
  const path = require("node:path").join(__dirname, file)
  if (!require("node:fs").statSync(path).isFile()) throw new Error("Expected a native file.")
  const addon = require(path)
  for (const name of ${JSON.stringify(names)}) {
    if (!Object.hasOwn(addon, name) || typeof addon[name] !== "function") {
      throw new Error("Missing native function " + name + ".")
    }
    exports[name] = addon[name]
  }
} catch (cause) {
  const host = process.platform + "-" + process.arch
  const error = new Error("Cannot load " + file + " on " + host + ". Rebuild the addon for this host with blood-js build.", { cause })
  error.code = "ERR_BLOOD_BINARY"
  throw error
}
`

  const esm = renderEsm(names)
  const manifest = {
    name: packageName(mod.namespace),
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
    files: ["index.js", "index.cjs", "index.d.ts", "index.d.cts", binaryName],
    bloodJs: { binary: binaryName },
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
  return types[baseType(type)] + (isOption(type) ? " | null" : "")
}

export function renderDeclarations(
  mod: BloodModule,
  asyncNames: ReadonlySet<string>,
  prefix: string,
) {
  return mod.functions
    .map(({ name, params, result }) => {
      const args = params.map((p) => `${p.name}: ${declaration(p.type)}`).join(", ")
      const ret = declaration(result)
      const out = asyncNames.has(name) ? `Promise<${ret}>` : ret
      return `${prefix}${name}(${args}): ${out}\n`
    })
    .join("")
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
  const describe = (type: BloodType) => ({ type: baseType(type), optional: isOption(type) })
  const functions = mod.functions.map((fn) => ({
    name: fn.name,
    params: fn.params.map(({ name, type }) => ({ name, ...describe(type) })),
    result: describe(fn.result),
  }))
  return {
    "package.json": JSON.stringify(manifest, null, 2) + "\n",
    "index.js": `import { instantiateModule } from "./runtime.js"
export const url = new URL(${JSON.stringify("./" + binary)}, import.meta.url)
export function instantiate(bytes) {
  return instantiateModule(bytes, ${JSON.stringify(functions)})
}
`,
    "runtime.js": readFileSync(new URL("./browser.js", import.meta.url), "utf8"),
    "index.d.ts": `export interface Bindings {
${renderDeclarations(mod, new Set(), "  ")}}
export declare const url: URL
export declare function instantiate(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<Bindings>
`,
  }
}
