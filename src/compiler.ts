import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isNativeTarget, linuxLibc, targetOf, targets, type NativeTarget } from "./targets.js"
import { renderAddon } from "./addon.js"
import { renderBridge } from "./bridge.js"
import type { BloodModule } from "./types.js"
import type { Project } from "./project.js"

export class BuildError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = "BuildError"
  }
}

function tool(
  command: string,
  args: string[],
  cwd: string,
  hint: string,
  env: NodeJS.ProcessEnv = {},
): string {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env, BLOOD_CPU: process.env.BLOOD_CPU ?? "generic" },
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error) {
    throw new BuildError("ERR_BLOOD_TOOL", `Could not run ${command}. ${hint}`, {
      cause: result.error,
    })
  }
  if (result.status !== 0) {
    let detail = [result.stderr, result.stdout].filter(Boolean).join("\n").trim()
    if (args.includes("--json") && result.stdout.startsWith("{")) {
      try {
        const info: unknown = JSON.parse(result.stdout)
        if (
          info &&
          typeof info === "object" &&
          "message" in info &&
          typeof info.message === "string"
        )
          detail = info.message
      } catch {
        // Keep diagnostics from a compiler that failed to emit valid metadata.
      }
    }
    throw new BuildError(
      "ERR_BLOOD_BUILD",
      `${command} failed (${result.signal ?? result.status}).\n${detail}`,
    )
  }
  return result.stdout
}

function executable(value: string): string {
  return value.includes("/") ? resolve(value) : value
}

function bloodTool(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
  const paths = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  const blood =
    process.env.BLOOD_BIN ??
    [...paths, join(homedir(), ".blood", "bin")]
      .map((dir) => resolve(dir, "blood"))
      .find((path) => existsSync(path)) ??
    "blood"
  return tool(
    executable(blood),
    args,
    cwd,
    "Install Blood or set BLOOD_BIN to the compiler executable.",
    { ...env, BLOOD_OFFLINE: "1", BLOOD_TOOLCHAIN_AUTO: "0" },
  )
}

export function inspectBlood(cwd: string, args: string[]): unknown {
  const result = bloodTool(cwd, [...args, "--json", "--frozen"])
  try {
    return JSON.parse(result)
  } catch (cause) {
    throw new BuildError(
      "ERR_BLOOD_PROJECT",
      "Blood did not return package metadata. Check your Blood installation.",
      { cause },
    )
  }
}

function compileBlood(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
  bloodTool(cwd, ["build", ...args, "--offline", "--db", ".store"], env)
}

function nodeHeaders(): string {
  const dirs =
    process.env.NODE_INCLUDE_DIR !== undefined
      ? [resolve(process.env.NODE_INCLUDE_DIR)]
      : [
          resolve(dirname(process.execPath), "../include/node"),
          "/usr/include/node",
          "/usr/local/include/node",
        ]
  const found = dirs.find((dir) => existsSync(join(dir, "node_api.h")))
  if (!found)
    throw new BuildError(
      "ERR_NODE_HEADERS",
      "Cannot find node_api.h. Set NODE_INCLUDE_DIR to the directory containing Node's development headers.",
    )
  return found
}

export function platformTag(): NativeTarget {
  const { platform, arch } = process
  const libc = platform === "linux" ? "-" + linuxLibc(process.report.getReport()) : ""
  const host = `${platform}-${arch}${libc}`
  if (isNativeTarget(host)) return host
  throw new BuildError(
    "ERR_BLOOD_TARGET",
    `Unsupported native target ${host}. Use one of ${targets.join(", ")}.`,
  )
}

function prepare(cwd: string, mod: BloodModule, source: string, wasm: boolean, project?: Project) {
  if (project && mod.functions.some((fn) => fn.tasks) && !project.caps.includes("Scheduler"))
    throw new BuildError(
      "ERR_BLOOD_PROJECT",
      "Add .Scheduler to the package.blood caps for @js async tasks.",
    )
  const { manifest, bridge } = renderBridge(mod, wasm, project)
  const dir = project?.adapter ?? cwd
  writeFileSync(join(dir, "package.blood"), manifest)
  if (!project) writeFileSync(join(dir, "entry.blood"), source)
  writeFileSync(join(dir, "bridge.blood"), bridge)
}

export function compileWasm(
  cwd: string,
  binary: string,
  mod: BloodModule,
  source: string,
  release: boolean,
  project?: Project,
) {
  prepare(cwd, mod, source, true, project)
  const local = join(homedir(), ".local", "opt", "wasi-sdk")
  const sdk =
    process.env.WASI_SDK_PATH ?? (existsSync(join(local, "bin/clang")) ? local : undefined)
  const cc = process.env.BLOOD_WASM_CC ?? process.env.BLOOD_CC ?? (sdk && join(sdk, "bin/clang"))
  const ld = process.env.BLOOD_WASM_LD ?? (sdk && join(sdk, "bin/wasm-ld"))
  compileBlood(
    project?.cwd ?? cwd,
    [
      project?.name ?? mod.namespace,
      ...(project ? ["--frozen"] : []),
      release ? "--release" : "--dev",
      "--target",
      "wasm32-unknown-unknown",
      "--emit",
      "cdylib",
      "-o",
      binary,
    ],
    {
      ...(cc !== undefined && { BLOOD_CC: executable(cc) }),
      ...(ld !== undefined && { BLOOD_WASM_LD: executable(ld) }),
    },
  )
}

export function compileNative(
  cwd: string,
  binary: string,
  mod: BloodModule,
  source: string,
  asyncNames: ReadonlySet<string>,
  release: boolean,
  target: NativeTarget,
  project?: Project,
) {
  const cross = target !== platformTag()
  const zig = executable(process.env.ZIG ?? "zig")
  const hint = "Install Zig or set ZIG to its executable for a Linux cross build."
  if (cross) {
    if (!target.startsWith("linux-"))
      throw new BuildError("ERR_BLOOD_TARGET", "Build darwin-arm64 on a Mac with Apple silicon.")
    tool(zig, ["version"], cwd, hint)
  }
  const arch = target.includes("-arm64") ? "aarch64" : "x86_64"
  const libc = target.endsWith("-musl") ? "musl" : "gnu"
  const headers = nodeHeaders()
  prepare(cwd, mod, source, false, project)
  writeFileSync(join(cwd, "addon.c"), renderAddon(mod, asyncNames))
  compileBlood(project?.cwd ?? cwd, [
    project?.name ?? mod.namespace,
    ...(project ? ["--frozen"] : []),
    release ? "--release" : "--dev",
    "--emit",
    "staticlib",
    ...(cross ? ["--target", `${arch}-unknown-linux-${libc}`] : []),
    "--emit-header",
    join(cwd, "bridge.h"),
    "-o",
    join(cwd, "libbridge.a"),
  ])
  if (cross) {
    // Zig does not accept --exclude-libs. Only Node's two registration symbols are public.
    writeFileSync(
      join(cwd, "exports.map"),
      "{ global: napi_register_module_v1; node_api_module_get_api_version_v1; local: *; };\n",
    )
  }
  const linking =
    target === "darwin-arm64"
      ? [
          "-bundle",
          "-undefined",
          "dynamic_lookup",
          "-Wl,-exported_symbol,_napi_register_module_v1",
          "-Wl,-exported_symbol,_node_api_module_get_api_version_v1",
        ]
      : [
          "-shared",
          cross ? "-Wl,--version-script=exports.map" : "-Wl,--exclude-libs,ALL",
          "-pthread",
          "-ldl",
          "-lm",
        ]
  const native = fileURLToPath(new URL("../native/", import.meta.url))
  tool(
    cross ? zig : executable(process.env.CC ?? "cc"),
    [
      ...(cross ? ["cc", "-target", `${arch}-linux-${libc === "gnu" ? "gnu.2.28" : "musl"}`] : []),
      "-std=c11",
      "-DNAPI_VERSION=8",
      "-fPIC",
      "-fvisibility=hidden",
      release ? "-O2" : "-O0",
      "-I",
      headers,
      "-I",
      native,
      "addon.c",
      "libbridge.a",
      ...linking,
      "-o",
      binary,
    ],
    cwd,
    cross ? hint : "Install a C compiler or set CC to its path.",
  )
  if (targetOf(readFileSync(binary)) !== target)
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      `The linked addon does not match ${target}. Check the C compiler and target libraries.`,
    )
}
