import { createHash } from "node:crypto"
import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { BuildError } from "./compiler.js"
import { renderNativePackage, type EnumTables } from "./loaders.js"
import { isNativeTarget, targetOf } from "./targets.js"
import { isExportName, isMemberName } from "./signatures.js"

function isEnumTables(value: unknown, names: string[]): value is EnumTables {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const entries = Object.entries(value)
  return (
    entries.length > 0 &&
    entries.every(([name, table]) => {
      if (!names.includes(name) || !table || typeof table !== "object" || Array.isArray(table))
        return false
      const values = Object.values(table)
      return (
        values.length > 0 &&
        new Set(values).size === values.length &&
        Object.keys(table).every((key) => key !== "__proto__" && /^[A-Za-z_]\w*$/.test(key)) &&
        (values.every(isMemberName) || values.every(Number.isSafeInteger))
      )
    })
  )
}

function isGroups(value: unknown, names: string[]): value is Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const entries = Object.entries(value)
  return (
    entries.length > 0 &&
    entries.every(
      ([name, keys]) =>
        names.includes(name) &&
        Array.isArray(keys) &&
        keys.length > 0 &&
        new Set(keys).size === keys.length &&
        keys.every((key) => typeof key === "string" && /^(?!__proto__$)[A-Za-z_]\w*$/.test(key)),
    )
  )
}

function isConstantNames(value: unknown, names: string[]): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    new Set(value).size === value.length &&
    value.every((name) => names.includes(name))
  )
}

export function digest(data: string | Buffer) {
  return createHash("sha256").update(data).digest("hex")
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
      /^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\.([\w-]+)\.node$/.exec(binary)
    if (
      !match ||
      !isNativeTarget(match[2]) ||
      typeof sourceHash !== "string" ||
      !/^[0-9a-f]{64}$/.test(sourceHash) ||
      !Array.isArray(names) ||
      !names.length ||
      !names.every(isExportName) ||
      new Set(names).size !== names.length
    )
      throw fail("Expected a single native build with its original manifest.")
    const enums: unknown = info.enums
    if (enums !== undefined && !isEnumTables(enums, names))
      throw fail("Invalid enum exports. Rebuild the native package.")
    const constants: unknown = info.constants
    if (constants !== undefined && !isConstantNames(constants, names))
      throw fail("Invalid constant exports. Rebuild the native package.")
    const groups: unknown = info.groups
    if (groups !== undefined && !isGroups(groups, names))
      throw fail("Invalid functions of a type. Rebuild the native package.")
    const namespace = match[1]!,
      target = match[2]
    const data = read(binary)
    if (targetOf(data) !== target || digest(data) !== sha256)
      throw fail("The native file does not match the target or checksum.")
    const declarations = read("index.d.ts").toString("utf8")
    const expected = renderNativePackage(namespace, names, declarations, {
      binary,
      sourceHash,
      sha256,
      exports: names,
      ...(enums && { enums }),
      ...(constants && { constants }),
      ...(groups && { groups }),
    })
    for (const [name, text] of Object.entries(expected)) {
      if (read(name).toString("utf8") !== text) throw fail(`Unexpected content in ${name}.`)
    }
    return {
      target,
      namespace,
      names: names as string[],
      enums,
      constants,
      groups,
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
  const { namespace, names, declarations, enums, constants, groups } = first
  const binaries: Record<string, string> = {}
  const files: Record<string, Buffer> = {}
  for (const item of packages) {
    if (item.sourceHash !== first.sourceHash || item.namespace !== namespace)
      throw invalid("Build all targets from the same source file.")
    if (
      item.declarations !== declarations ||
      JSON.stringify(item.enums) !== JSON.stringify(enums) ||
      JSON.stringify(item.constants) !== JSON.stringify(constants) ||
      JSON.stringify(item.groups) !== JSON.stringify(groups) ||
      JSON.stringify(item.names) !== JSON.stringify(names)
    )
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
    loaders: renderNativePackage(namespace, names, declarations, {
      binaries,
      ...(enums && { enums }),
      ...(constants && { constants }),
      ...(groups && { groups }),
    }),
  }
}
