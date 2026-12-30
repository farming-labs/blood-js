import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { BuildError, compileNative, compileWasm, platformTag } from "./compiler.js"
import { renderDeclarations, renderLoaders, renderWasmLoaders } from "./loaders.js"
import { exportedNames } from "./types.js"
import { parseModule } from "./signatures.js"

export { BuildError } from "./compiler.js"

export interface WasmBuildOptions {
  /** A standalone .blood file. Its public functions become the addon's exports. */
  entry: string
  /** A dedicated output directory. Defaults to dist in the current directory. */
  outDir?: string
  /** Optimize the compiled code for distribution. */
  release?: boolean
}

export interface BuildOptions extends WasmBuildOptions {
  /** Functions to run on Node's worker pool and expose as Promises. */
  async?: readonly string[]
}

export interface WasmBuildResult {
  outDir: string
  binary: string
  esm: string
  types: string
  exports: string[]
}

export interface BuildResult extends WasmBuildResult {
  cjs: string
}

function checkDestination(outDir: string, binary: string, files: string[]) {
  const stat = lstatSync(outDir, { throwIfNoEntry: false })
  if (stat === undefined) return
  const refuse = () =>
    new BuildError(
      "ERR_BLOOD_OUTPUT",
      `Cannot replace ${outDir}. Use a dedicated empty --out-dir or rebuild the same addon.`,
    )
  if (!stat.isDirectory()) throw refuse()
  const entries = readdirSync(outDir, { withFileTypes: true })
  if (!entries.length) return
  const allowed = new Set([...files, binary])
  if (entries.some((file) => !file.isFile() || !allowed.has(file.name))) throw refuse()
  if (!entries.some((file) => file.name === "package.json")) throw refuse()
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(outDir, "package.json"), "utf8"))
  } catch (cause) {
    throw new BuildError("ERR_BLOOD_OUTPUT", refuse().message, { cause })
  }
  if (manifest?.bloodJs?.binary !== binary) throw refuse()
}

export type TypeOptions = Pick<BuildOptions, "entry" | "async">

function readEntry(options: TypeOptions) {
  if (typeof options?.entry !== "string" || !options.entry.endsWith(".blood")) {
    throw new BuildError("ERR_BLOOD_ENTRY", "Pass a .blood file as the entry.")
  }
  if (options.async !== undefined && !Array.isArray(options.async)) {
    throw new BuildError("ERR_BLOOD_OPTION", "Pass an array of function names for async.")
  }
  const entry = resolve(options.entry)
  let source: string
  try {
    source = readFileSync(entry, "utf8")
  } catch (cause) {
    throw new BuildError("ERR_BLOOD_ENTRY", `Cannot read ${entry}. Pass a readable .blood file.`, {
      cause,
    })
  }
  const mod = parseModule(source, entry)
  const names = exportedNames(mod)
  const asyncNames = new Set(options.async)
  for (const name of asyncNames) {
    if (mod.functions.some((fn) => fn.member && (fn.member.owner === name || fn.name === name)))
      throw new BuildError(
        "ERR_BLOOD_ASYNC",
        `Use a free function for async work. Class '${name}' stays on its owner thread.`,
      )
    if (
      mod.functions
        .find((fn) => fn.name === name)
        ?.params.some((p) => typeof p.type === "object" && p.type.kind === "callback")
    )
      throw new BuildError(
        "ERR_BLOOD_ASYNC",
        `Remove \`--async ${name}\`. JavaScript callbacks run on the calling thread.`,
      )
    if (!names.includes(name))
      throw new BuildError(
        "ERR_BLOOD_ASYNC",
        `Unknown async export '${name}'. Choose from ${names.join(", ")}.`,
      )
  }
  return { source, mod, names, asyncNames }
}

/** Create TypeScript declarations for direct .blood imports without compiling native code. */
export function generateTypes(options: TypeOptions): string {
  const { mod, asyncNames } = readEntry(options)
  return renderDeclarations(mod, asyncNames, "export declare function ")
}

function compile(options: BuildOptions, wasm: boolean): WasmBuildResult {
  const { source, mod, names, asyncNames } = readEntry(options)
  if (
    options.outDir !== undefined &&
    (typeof options.outDir !== "string" || !options.outDir.trim())
  ) {
    throw new BuildError("ERR_BLOOD_OUTPUT", "Pass a non-empty output directory.")
  }
  if (options.release !== undefined && typeof options.release !== "boolean") {
    throw new BuildError("ERR_BLOOD_OPTION", "Pass true or false for release.")
  }
  const outDir = resolve(options.outDir ?? "dist")
  if (wasm && options.async?.length) {
    throw new BuildError(
      "ERR_BLOOD_ASYNC",
      "Remove --async. Node's worker pool is unavailable in WebAssembly.",
    )
  }
  const binary = wasm ? `${mod.namespace}.wasm` : `${mod.namespace}.${platformTag()}.node`
  const loaders = wasm ? renderWasmLoaders(mod, binary) : renderLoaders(mod, asyncNames, binary)
  checkDestination(outDir, binary, Object.keys(loaders))
  mkdirSync(dirname(outDir), { recursive: true })
  const work = mkdtempSync(join(dirname(outDir), ".blood-js-"))
  try {
    const stage = join(work, "output")
    mkdirSync(stage)
    const target = join(stage, binary)
    const release = options.release ?? false
    if (wasm) compileWasm(work, target, mod, source, release)
    else compileNative(work, target, mod, source, asyncNames, release)
    for (const [name, content] of Object.entries(loaders)) writeFileSync(join(stage, name), content)
    // Never truncate a mapped binary. Keep the last working build until compilation succeeds.
    checkDestination(outDir, binary, Object.keys(loaders))
    mkdirSync(outDir, { recursive: true })
    for (const name of [binary, ...Object.keys(loaders)])
      renameSync(join(stage, name), join(outDir, name))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return {
    outDir,
    binary: join(outDir, binary),
    esm: join(outDir, "index.js"),
    types: join(outDir, "index.d.ts"),
    exports: names,
  }
}

/** Build a native Node-API addon and its JS and TypeScript entry points. */
export function build(options: BuildOptions): BuildResult {
  const output = compile(options, false)
  return { ...output, cjs: join(output.outDir, "index.cjs") }
}

/** Build a standalone browser module. The caller supplies the bytes to instantiate(). */
export function buildWasm(options: WasmBuildOptions): WasmBuildResult {
  return compile(options, true)
}
