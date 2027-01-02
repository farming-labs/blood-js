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
import { digest, gather } from "./artifacts.js"
import { BuildError, compileNative, compileWasm, platformTag } from "./compiler.js"
import { renderDeclarations, renderLoaders, renderWasmLoaders } from "./loaders.js"
import { exportedNames, requiresOwnerThread } from "./types.js"
import { parseModule } from "./signatures.js"
import { otherSources, stageProject } from "./project.js"

import { isNativeTarget, targets, type NativeTarget } from "./targets.js"

export { BuildError } from "./compiler.js"
export type { NativeTarget } from "./targets.js"

export interface WasmBuildOptions {
  /** A .blood file in a package or on its own. Its public functions become the addon's exports. */
  entry: string
  /** A dedicated output directory. Defaults to dist in the current directory. */
  outDir?: string
  /** Optimize the compiled code for distribution. */
  release?: boolean
}

export interface BuildOptions extends WasmBuildOptions {
  /** Native destination. Defaults to the running host. Experimental Windows and Android builds need the destination SDK. */
  target?: NativeTarget
  /** Function names or qualified method names such as Total.sumValues to run on a worker. */
  async?: readonly string[]
}

export interface WasmBuildResult {
  /** Absolute source and manifest paths that participated in this build. */
  sources: string[]
  outDir: string
  binary: string
  esm: string
  types: string
  exports: string[]
}

export interface BuildResult extends WasmBuildResult {
  cjs: string
}

type Targets = string | Record<string, string>

function checkDestination(outDir: string, binary: Targets, files: string[]) {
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
  const allowed = new Set(files)
  if (entries.some((file) => !file.isFile() || !allowed.has(file.name))) throw refuse()
  if (!entries.some((file) => file.name === "package.json")) throw refuse()
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(outDir, "package.json"), "utf8"))
  } catch (cause) {
    throw new BuildError("ERR_BLOOD_OUTPUT", refuse().message, { cause })
  }
  const prior = typeof binary === "string" ? manifest?.bloodJs?.binary : manifest?.bloodJs?.binaries
  if (JSON.stringify(prior) !== JSON.stringify(binary)) throw refuse()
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
  const sources = new Map([[entry, source]])
  const mod = parseModule(source, entry, () => {
    const others = otherSources(entry)
    for (const file of others.flat()) sources.set(file.filename, file.source)
    return others
  })
  const names = exportedNames(mod)
  const asyncNames = new Set(options.async)
  const eligible = mod.functions
    .filter((fn) => !fn.constant && !requiresOwnerThread(fn) && !fn.params.some((p) => p.mutable))
    .map((fn) => fn.name)
  for (const fn of mod.functions) if (fn.async) asyncNames.add(fn.name)
  for (const name of asyncNames) {
    if (
      mod.functions.some(
        (fn) => fn.member?.owner === name || (fn.name === name && requiresOwnerThread(fn)),
      )
    )
      throw new BuildError(
        "ERR_BLOOD_ASYNC",
        `Keep '${name}' synchronous. A worker runs functions and methods whose classes are all portable, but no constructor, property or \`dispose\`.`,
      )
    if (mod.functions.some((fn) => fn.name === name && fn.params.some((p) => p.mutable)))
      throw new BuildError(
        "ERR_BLOOD_ASYNC",
        `Remove --async ${name}. A mutable slice needs a synchronous call.`,
      )
    if (!eligible.includes(name))
      throw new BuildError(
        "ERR_BLOOD_ASYNC",
        eligible.length
          ? `Unknown async export '${name}'. Choose from ${eligible.join(", ")}.`
          : `Unknown async export '${name}'. Export a free function or a static method without class state.`,
      )
  }
  return { entry, source, sources, mod, names, asyncNames }
}

/** Create TypeScript declarations for direct .blood imports without compiling native code. */
export function generateTypes(options: TypeOptions): string {
  const { mod, asyncNames } = readEntry(options)
  return renderDeclarations(mod, asyncNames, "export declare function ")
}

function destination(path?: string) {
  if (path !== undefined && (typeof path !== "string" || !path.trim())) {
    throw new BuildError("ERR_BLOOD_OUTPUT", "Pass a non-empty output directory.")
  }
  return resolve(path ?? "dist")
}

function stagePackage(
  outDir: string,
  binary: Targets,
  loaders: Record<string, string>,
  buildFiles: (work: string, stage: string) => void,
) {
  const files = [
    ...(typeof binary === "string" ? [binary] : Object.values(binary)),
    ...Object.keys(loaders),
  ]
  checkDestination(outDir, binary, files)
  mkdirSync(dirname(outDir), { recursive: true })
  const work = mkdtempSync(join(dirname(outDir), ".blood-js-"))
  try {
    const stage = join(work, "output")
    mkdirSync(stage)
    buildFiles(work, stage)
    for (const [name, content] of Object.entries(loaders)) writeFileSync(join(stage, name), content)
    // Never truncate a mapped binary. Keep the last working build until compilation succeeds.
    checkDestination(outDir, binary, files)
    mkdirSync(outDir, { recursive: true })
    for (const name of files) renameSync(join(stage, name), join(outDir, name))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

export interface ArtifactOptions {
  /** Native build directories from the same source, one per target. */
  inputs: readonly string[]
  /** A dedicated output directory, separate from each input. */
  outDir?: string
}

export interface ArtifactResult extends Omit<BuildResult, "binary" | "sources"> {
  /** Absolute binary path for each supported host included in the package. */
  binaries: Record<string, string>
}

/** Assemble a self-contained package without loading or compiling its native inputs. */
export function collectArtifacts(options: ArtifactOptions): ArtifactResult {
  const outDir = destination(options?.outDir)
  const { binaries, files, names, loaders } = gather(options?.inputs)
  stagePackage(outDir, binaries, loaders, (_, stage) => {
    for (const [name, data] of Object.entries(files)) writeFileSync(join(stage, name), data)
  })
  return {
    outDir,
    binaries: Object.fromEntries(
      Object.entries(binaries).map(([host, file]) => [host, join(outDir, file)]),
    ),
    esm: join(outDir, "index.js"),
    cjs: join(outDir, "index.cjs"),
    types: join(outDir, "index.d.ts"),
    exports: names,
  }
}

function compile(options: BuildOptions, wasm: boolean): WasmBuildResult {
  const { entry, source, sources: known, mod, names, asyncNames } = readEntry(options)
  const outDir = destination(options.outDir)
  if (options.release !== undefined && typeof options.release !== "boolean") {
    throw new BuildError("ERR_BLOOD_OPTION", "Pass true or false for release.")
  }
  if (wasm && asyncNames.size) {
    throw new BuildError(
      "ERR_BLOOD_ASYNC",
      "Remove --async and @js async. Node's worker pool is unavailable in WebAssembly.",
    )
  }
  const served = mod.functions.find((fn) => fn.needs)
  if (wasm && served) {
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      `Build this source for Node. '${served.name}' needs ${served.needs![0]}, which WebAssembly does not have.`,
    )
  }
  if (options.target !== undefined && (wasm || !isNativeTarget(options.target))) {
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      wasm
        ? "Remove the native target when building WebAssembly."
        : `Choose a native target from ${targets.join(", ")}.`,
    )
  }
  const platform = wasm ? undefined : (options.target ?? platformTag())
  const binary = wasm ? `${mod.namespace}.wasm` : `${mod.namespace}.${platform}.node`
  const loaders = wasm ? renderWasmLoaders(mod, binary) : renderLoaders(mod, asyncNames, binary)
  let sources = [entry]
  stagePackage(outDir, binary, loaders, (work, stage) => {
    const project = stageProject(work, entry, known, mod.files ?? [], outDir)
    if (project) sources = project.sources
    const target = join(stage, binary)
    const release = options.release ?? false
    if (wasm) compileWasm(work, target, mod, source, release, project)
    else {
      compileNative(work, target, mod, source, asyncNames, release, platform!, project)
      loaders["package.json"] = renderLoaders(mod, asyncNames, binary, {
        sourceHash: project?.sourceHash ?? digest(source),
        sha256: digest(readFileSync(target)),
      })["package.json"]!
    }
  })
  return {
    sources,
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
