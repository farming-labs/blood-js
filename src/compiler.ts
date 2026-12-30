import { spawnSync } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { renderAddon } from "./addon.js"
import { renderBridge } from "./bridge.js"
import type { BloodModule } from "./types.js"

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
): void {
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
    const detail = [result.stderr, result.stdout].filter(Boolean).join("\n").trim()
    throw new BuildError(
      "ERR_BLOOD_BUILD",
      `${command} failed (${result.signal ?? result.status}).\n${detail}`,
    )
  }
}

function executable(value: string): string {
  return value.includes("/") ? resolve(value) : value
}

function compileBlood(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
  const paths = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  const blood =
    process.env.BLOOD_BIN ??
    [...paths, join(homedir(), ".blood", "bin")]
      .map((dir) => resolve(dir, "blood"))
      .find((path) => existsSync(path)) ??
    "blood"
  tool(
    executable(blood),
    ["build", ...args, "--offline", "--db", ".store"],
    cwd,
    "Install Blood or set BLOOD_BIN to the compiler executable.",
    env,
  )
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

export function platformTag(): string {
  const { platform, arch } = process
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64"
  if (platform === "linux" && (arch === "x64" || arch === "arm64")) {
    const { header } = process.report.getReport() as { header: { glibcVersionRuntime?: string } }
    if (header.glibcVersionRuntime) return `linux-${arch}-gnu`
  }
  throw new BuildError(
    "ERR_BLOOD_TARGET",
    `Unsupported native target ${platform}-${arch}. Use macOS arm64 or Linux x64/arm64 with glibc.`,
  )
}

function prepare(cwd: string, mod: BloodModule, source: string, wasm: boolean) {
  const { manifest, bridge } = renderBridge(mod, wasm)
  writeFileSync(join(cwd, "package.blood"), manifest)
  writeFileSync(join(cwd, "entry.blood"), source)
  writeFileSync(join(cwd, "bridge.blood"), bridge)
}

export function compileWasm(
  cwd: string,
  binary: string,
  mod: BloodModule,
  source: string,
  release: boolean,
) {
  prepare(cwd, mod, source, true)
  const local = join(homedir(), ".local", "opt", "wasi-sdk")
  const sdk =
    process.env.WASI_SDK_PATH ?? (existsSync(join(local, "bin/clang")) ? local : undefined)
  const cc = process.env.BLOOD_WASM_CC ?? process.env.BLOOD_CC ?? (sdk && join(sdk, "bin/clang"))
  const ld = process.env.BLOOD_WASM_LD ?? (sdk && join(sdk, "bin/wasm-ld"))
  compileBlood(
    cwd,
    [
      mod.namespace,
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
) {
  const headers = nodeHeaders()
  prepare(cwd, mod, source, false)
  writeFileSync(join(cwd, "addon.c"), renderAddon(mod, asyncNames))
  compileBlood(cwd, [
    mod.namespace,
    release ? "--release" : "--dev",
    "--emit",
    "staticlib",
    "--emit-header",
    "bridge.h",
    "-o",
    "libbridge.a",
  ])
  const linking =
    process.platform === "darwin"
      ? [
          "-bundle",
          "-undefined",
          "dynamic_lookup",
          "-Wl,-exported_symbol,_napi_register_module_v1",
          "-Wl,-exported_symbol,_node_api_module_get_api_version_v1",
        ]
      : ["-shared", "-Wl,--exclude-libs,ALL", "-pthread", "-ldl", "-lm"]
  const native = fileURLToPath(new URL("../native/", import.meta.url))
  tool(
    executable(process.env.CC ?? "cc"),
    [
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
    "Install a C compiler or set CC to its path.",
  )
}
