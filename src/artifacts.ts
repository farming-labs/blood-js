import { createHash } from "node:crypto"
import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { BuildError } from "./compiler.js"
import { renderNativePackage } from "./loaders.js"
import { isExportName } from "./signatures.js"

export function digest(data: string | Buffer) {
  return createHash("sha256").update(data).digest("hex")
}

function targetOf(data: Buffer) {
  if (data.length < 32) return
  if (
    data.readUInt32LE(0) === 0xfeedfacf &&
    data.readUInt32LE(4) === 0x0100000c &&
    data.readUInt32LE(12) === 8
  )
    return "darwin-arm64"
  if (
    data.readUInt32BE(0) !== 0x7f454c46 ||
    data[4] !== 2 ||
    data[5] !== 1 ||
    data.readUInt16LE(16) !== 3
  )
    return
  const arch = data.readUInt16LE(18)
  if (arch === 62) return "linux-x64-gnu"
  if (arch === 183) return "linux-arm64-gnu"
}

function invalid(message: string, cause?: unknown) {
  return new BuildError("ERR_BLOOD_ARTIFACT", message, { cause })
}

function readArtifact(dir: string) {
  const fail = (detail: string) =>
    invalid(`Cannot use ${dir}. ${detail} Rebuild it with blood-js build.`)
  function read(name: string) {
    const file = join(dir, name)
    if (!lstatSync(file).isFile()) throw fail(`Expected a regular file for ${name}.`)
    return readFileSync(file)
  }
  try {
    if (typeof dir !== "string" || !dir.trim() || !lstatSync(dir).isDirectory())
      throw fail("Pass a native build directory.")
    const info = JSON.parse(read("package.json").toString("utf8"))?.bloodJs
    const { binary, sourceHash, sha256, exports: names } = info ?? {}
    const match =
      typeof binary === "string" &&
      /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\.(darwin-arm64|linux-(?:x64|arm64)-gnu)\.node$/.exec(
        binary,
      )
    if (
      !match ||
      typeof sourceHash !== "string" ||
      !/^[0-9a-f]{64}$/.test(sourceHash) ||
      !Array.isArray(names) ||
      !names.length ||
      !names.every(isExportName) ||
      new Set(names).size !== names.length
    )
      throw fail("Expected a single native build with its original manifest.")
    const namespace = match[1]!,
      target = match[2]!
    const data = read(binary)
    if (targetOf(data) !== target || digest(data) !== sha256)
      throw fail("The native file does not match the target or checksum.")
    const declarations = read("index.d.ts").toString("utf8")
    const expected = renderNativePackage(namespace, names, declarations, {
      binary,
      sourceHash,
      sha256,
      exports: names,
    })
    for (const [name, text] of Object.entries(expected)) {
      if (read(name).toString("utf8") !== text) throw fail(`Unexpected content in ${name}.`)
    }
    return {
      target,
      namespace,
      names: names as string[],
      binary: binary as string,
      sourceHash,
      declarations,
      data,
    }
  } catch (cause) {
    if (cause instanceof BuildError) throw cause
    throw invalid(`Cannot read ${dir}. Pass a complete native build directory.`, cause)
  }
}

export function gather(inputs: readonly string[]) {
  if (!Array.isArray(inputs) || !inputs.length)
    throw invalid("Pass at least one native build directory.")
  const packages = inputs.map(readArtifact).sort((a, b) => a.target.localeCompare(b.target))
  const first = packages[0]!
  const { namespace, names, declarations } = first
  const binaries: Record<string, string> = {}
  const files: Record<string, Buffer> = {}
  for (const item of packages) {
    if (item.sourceHash !== first.sourceHash || item.namespace !== namespace)
      throw invalid("Build all targets from the same source file.")
    if (item.declarations !== declarations || JSON.stringify(item.names) !== JSON.stringify(names))
      throw invalid("Build every target with the same declarations, async options and exports.")
    if (Object.hasOwn(binaries, item.target))
      throw invalid(`Pass only one build for ${item.target}.`)
    binaries[item.target] = item.binary
    files[item.binary] = item.data
  }
  return {
    binaries,
    files,
    names,
    loaders: renderNativePackage(namespace, names, declarations, { binaries }),
  }
}
