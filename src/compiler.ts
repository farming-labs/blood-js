import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isNativeTarget, linuxLibc, targetOf, targets, type NativeTarget } from "./targets.js"
import { renderAddon } from "./addon.js"
import { renderBridge } from "./bridge.js"
import { capabilities, type BloodModule } from "./types.js"
import type { Project } from "./project.js"

const native = fileURLToPath(new URL("../native/", import.meta.url))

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
        const { message, diagnostics } = JSON.parse(result.stdout) as {
          message?: unknown
          diagnostics?: unknown
        }
        if (typeof message === "string") detail = message
        else if (Array.isArray(diagnostics) && diagnostics.length) detail = diagnostics.join("\n")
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
  const cc = env?.BLOOD_CC ?? process.env.BLOOD_CC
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
    {
      ...env,
      ...(cc !== undefined && { BLOOD_CC: executable(cc) }),
      BLOOD_OFFLINE: "1",
      BLOOD_TOOLCHAIN_AUTO: "0",
    },
  )
}

export function bloodVersion(cwd: string): string {
  return bloodTool(cwd, ["--version"]).trim()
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

export function nodeHeaders(): string {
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
  if (platform === "android")
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      "Build Android ARM64 addons on macOS or Linux with --target android-arm64 and ANDROID_NDK_HOME.",
    )
  if (platform === "win32")
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      "Build Windows addons on macOS or Linux with an explicit --target and BLOOD_WINDOWS_SDK.",
    )
  const libc = platform === "linux" ? "-" + linuxLibc(process.report.getReport()) : ""
  const host = `${platform}-${arch}${libc}`
  if (isNativeTarget(host)) return host
  throw new BuildError(
    "ERR_BLOOD_TARGET",
    `Unsupported native target ${host}. Use one of ${targets.join(", ")}.`,
  )
}

function prepare(
  cwd: string,
  mod: BloodModule,
  source: string,
  wasm: boolean,
  project?: Project,
  asyncNames?: ReadonlySet<string>,
) {
  const denied = project && capabilities(mod).find(({ cap }) => !project.caps.includes(cap))
  if (denied)
    throw new BuildError(
      "ERR_BLOOD_PROJECT",
      `Add .${denied.cap} to the caps in package.blood. '${denied.name}' needs ${denied.service}.`,
    )
  const { manifest, bridge } = renderBridge(mod, wasm, project, asyncNames)
  const dir = project?.adapter ?? cwd
  writeFileSync(join(dir, "package.blood"), manifest)
  const entry = project?.entry ?? join(dir, "entry.blood")
  writeFileSync(entry, source)
  for (const { text, filename, namespace } of mod.helpers ?? []) {
    // Another file can end in a different namespace.
    if (filename) appendFileSync(project!.copyOf(filename), `\nnamespace ${namespace}\n${text}\n`)
    else appendFileSync(entry, `\n${text}\n`)
  }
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
      ...(cc !== undefined && { BLOOD_CC: cc }),
      ...(ld !== undefined && { BLOOD_WASM_LD: executable(ld) }),
    },
  )
}

// Blood emits a C header for Intel macOS cdylibs, but cannot emit a static archive.
// ThinLTO sends the complete link to the configured Clang driver in both profiles.
function compileIntelMac(cwd: string, dir: string, args: string[], release: boolean) {
  const driver = join(cwd, "clang")
  writeFileSync(driver, readFileSync(join(native, "darwin-x64.sh")), { flag: "wx", mode: 0o700 })
  compileBlood(
    dir,
    [
      ...args,
      "--release",
      ...(!release ? ["--opt", "0"] : []),
      "--lto",
      "thin",
      "--target",
      "x86_64-apple-darwin",
      "--emit",
      "cdylib",
      "--emit-header",
      join(cwd, "bridge.h"),
      "-o",
      join(cwd, "bridge.dylib"),
    ],
    {
      BLOOD_JS_CLANG: executable(process.env.BLOOD_CC ?? "clang"),
      BLOOD_CC: driver,
      BLOOD_DIRECT_LD: "0",
    },
  )
  const file = join(cwd, "bridge.target")
  const target = existsSync(file) ? readFileSync(file, "utf8") : ""
  if (
    !/^--target=x86_64-apple-macosx\d+\.\d+(?:\.\d+)?$/.test(target) ||
    !existsSync(join(cwd, "bridge.o"))
  )
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      "Blood did not supply the Intel macOS link inputs. Check the Blood version and BLOOD_CC.",
    )
  return target
}

function androidTools() {
  const env = process.env
  const configured = env.ANDROID_NDK_HOME || env.ANDROID_NDK_ROOT
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT
  const hint = "Set ANDROID_NDK_HOME to a complete Android NDK with ARM64 API 28 support."
  let ndk = configured && resolve(configured)
  if (!ndk && sdk) {
    const versions = resolve(sdk, "ndk")
    const roots = existsSync(versions)
      ? readdirSync(versions, { withFileTypes: true })
          .filter((item) => item.isDirectory() && !item.name.startsWith("."))
          .map((item) => join(versions, item.name))
      : []
    const bundle = resolve(sdk, "ndk-bundle")
    if (existsSync(bundle)) roots.push(bundle)
    if (roots.length > 1)
      throw new BuildError("ERR_BLOOD_TARGET", `Found multiple NDKs in ${sdk}. ${hint}`)
    ndk = roots[0]
  }
  if (!ndk) throw new BuildError("ERR_BLOOD_TARGET", hint)
  const host = process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64"
  const base = join(ndk, "toolchains/llvm/prebuilt", host)
  const bin = join(base, "bin")
  const libs = join(base, "sysroot/usr/lib/aarch64-linux-android/28")
  const required = [
    join(bin, "clang"),
    join(bin, "ld.lld"),
    join(libs, "crtbegin_so.o"),
    join(libs, "libc.so"),
  ]
  const missing = required.filter((file) => !existsSync(file))
  if (missing.length)
    throw new BuildError("ERR_BLOOD_TARGET", `Missing ${missing.join(", ")}. ${hint}`)
  return { ndk, bin }
}

function compileAndroid(cwd: string, dir: string, args: string[], release: boolean) {
  const { ndk, bin } = androidTools()
  const driver = join(cwd, "clang")
  writeFileSync(driver, readFileSync(join(native, "android-arm64.sh")), { flag: "wx", mode: 0o700 })
  compileBlood(
    dir,
    [
      ...args,
      release ? "--release" : "--dev",
      "--lto",
      "off",
      "--target",
      "aarch64-linux-android",
      "--emit",
      "cdylib",
      "--emit-header",
      join(cwd, "bridge.h"),
      "-o",
      join(cwd, "bridge.so"),
    ],
    {
      ANDROID_NDK_HOME: ndk,
      BLOOD_JS_NDK_BIN: bin,
      BLOOD_LLVM_BIN: bin,
      BLOOD_CC: driver,
      BLOOD_DIRECT_LD: "0",
    },
  )
  if (!existsSync(join(cwd, "bridge.o")) || !existsSync(join(cwd, "bridge.h")))
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      "Blood did not supply the Android link inputs. Check the Blood version and ANDROID_NDK_HOME.",
    )
  return join(bin, "clang")
}

function compileWindows(
  cwd: string,
  dir: string,
  args: string[],
  release: boolean,
  binary: string,
  headers: string,
  arch: "x86_64" | "aarch64",
  imports: string,
) {
  const configured = process.env.BLOOD_WINDOWS_SDK
  if (!configured?.trim())
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      "Set BLOOD_WINDOWS_SDK to a prepared Windows cross-build SDK. See docs/windows.md.",
    )
  const sdk = resolve(configured)
  const machine = arch === "x86_64" ? "x64" : "arm64"
  const root = join(sdk, machine === "x64" ? "clang64" : "clangarm64")
  const required = [
    join(sdk, "win-" + machine, "node.lib"),
    join(root, "include/_mingw.h"),
    join(root, "include/pthread.h"),
    join(root, "lib/dllcrt2.o"),
    join(root, "lib/libucrt.a"),
    join(root, "lib/libwinpthread.a"),
    join(root, `lib/clang/23/lib/windows/libclang_rt.builtins-${arch}.a`),
  ]
  const missing = required.filter((file) => !existsSync(file))
  if (missing.length)
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      `Missing ${missing.join(", ")}. Check BLOOD_WINDOWS_SDK for Windows ${machine}.`,
    )
  const llvm = process.env.BLOOD_LLVM_BIN ? resolve(process.env.BLOOD_LLVM_BIN) : ""
  for (const command of ["llvm-ar", "ld.lld"]) {
    tool(
      join(llvm, command),
      ["--version"],
      cwd,
      "Install LLVM and LLD or set BLOOD_LLVM_BIN to their bin directory.",
    )
  }
  const driver = join(cwd, "clang")
  const env = {
    BLOOD_JS_ARCH: machine,
    BLOOD_JS_CLANG: executable(process.env.BLOOD_CC ?? "clang"),
    BLOOD_WINDOWS_SDK: sdk,
    ...(llvm && { BLOOD_LLVM_BIN: llvm }),
    BLOOD_CC: driver,
    BLOOD_DIRECT_LD: "0",
  }
  writeFileSync(driver, readFileSync(join(native, "windows.sh")), { flag: "wx", mode: 0o700 })
  const cc = executable(process.env.CC ?? "clang")
  const hint = "Use Clang and check BLOOD_WINDOWS_SDK for the destination architecture."
  const adapter = (name: string) =>
    tool(
      cc,
      [
        `--target=${arch}-w64-windows-gnu`,
        `--sysroot=${root}`,
        "-std=c11",
        "-DNAPI_VERSION=8",
        "-D_UCRT",
        ...(machine === "x64"
          ? ["-fms-extensions", "-include", join(native, "windows-x64.h")]
          : []),
        release ? "-O2" : "-O0",
        "-I",
        headers,
        "-I",
        native,
        "-c",
        name + ".c",
        "-o",
        name + ".obj",
      ],
      cwd,
      hint,
    )
  writeFileSync(join(cwd, "imports.c"), imports)
  adapter("imports")
  compileBlood(
    dir,
    [
      ...args,
      release ? "--release" : "--dev",
      "--lto",
      "off",
      "--target",
      `${arch}-pc-windows-msvc`,
      "--emit",
      "cdylib",
      "--emit-header",
      join(cwd, "bridge.h"),
      "-o",
      join(cwd, "bridge.dll"),
    ],
    env,
  )
  if (!existsSync(join(cwd, "bridge.a")) || !existsSync(join(cwd, "bridge.h")))
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      "Blood did not supply the Windows link inputs. Check the Blood version and BLOOD_CC.",
    )
  adapter("addon")
  tool(driver, ["--node-addon", binary], cwd, hint, env)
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
  const mac = target.startsWith("darwin-")
  const intelMac = target === "darwin-x64"
  const cross = target !== platformTag()
  const windows = target.startsWith("win32-")
  const linuxCross = cross && target.startsWith("linux-")
  if (cross && mac && (!intelMac || process.platform !== "darwin"))
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      "Build darwin-x64 on macOS and darwin-arm64 on Apple silicon.",
    )
  const zig = executable(process.env.ZIG ?? "zig")
  const hint = "Install Zig or set ZIG to its executable for a Linux cross build."
  if (linuxCross) tool(zig, ["version"], cwd, hint)
  const arch = target.includes("-arm64") ? "aarch64" : "x86_64"
  const libc = target.endsWith("-musl") ? "musl" : "gnu"
  const headers = nodeHeaders()
  prepare(cwd, mod, source, false, project, asyncNames)
  writeFileSync(join(cwd, "addon.c"), renderAddon(mod, asyncNames))
  const bloodDir = project?.cwd ?? cwd
  const args = [project?.name ?? mod.namespace, ...(project ? ["--frozen"] : [])]
  if (windows) {
    compileWindows(
      cwd,
      bloodDir,
      args,
      release,
      binary,
      headers,
      arch,
      renderAddon(mod, asyncNames, "imports"),
    )
    return verifyTarget(binary, target)
  }
  const androidCC =
    target === "android-arm64" ? compileAndroid(cwd, bloodDir, args, release) : undefined
  const ccArgs: string[] = []
  if (androidCC) {
    ccArgs.push(
      "--target=aarch64-unknown-linux-android28",
      "-Wl,-z,max-page-size=16384",
      "-Wl,--gc-sections",
    )
  } else if (intelMac) {
    ccArgs.push(compileIntelMac(cwd, bloodDir, args, release), "-Wl,-fatal_warnings")
  } else {
    compileBlood(bloodDir, [
      ...args,
      release ? "--release" : "--dev",
      "--emit",
      "staticlib",
      ...(linuxCross ? ["--target", `${arch}-unknown-linux-${libc}`] : []),
      "--emit-header",
      join(cwd, "bridge.h"),
      "-o",
      join(cwd, "libbridge.a"),
    ])
  }
  if (linuxCross) {
    ccArgs.push("cc", "-target", `${arch}-linux-${libc === "gnu" ? "gnu.2.28" : "musl"}`)
  }
  if (linuxCross || androidCC) {
    // Only Node's two registration symbols are public.
    writeFileSync(
      join(cwd, "exports.map"),
      "{ global: napi_register_module_v1; node_api_module_get_api_version_v1; local: *; };\n",
    )
  }
  const linking = mac
    ? [
        "-bundle",
        "-undefined",
        "dynamic_lookup",
        "-Wl,-exported_symbol,_napi_register_module_v1",
        "-Wl,-exported_symbol,_node_api_module_get_api_version_v1",
      ]
    : [
        "-shared",
        linuxCross || androidCC ? "-Wl,--version-script=exports.map" : "-Wl,--exclude-libs,ALL",
        ...(androidCC ? [] : ["-pthread"]),
        "-ldl",
        "-lm",
      ]
  tool(
    linuxCross ? zig : (androidCC ?? executable(process.env.CC ?? "cc")),
    [
      ...ccArgs,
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
      intelMac || androidCC ? "bridge.o" : "libbridge.a",
      ...linking,
      "-o",
      binary,
    ],
    cwd,
    linuxCross
      ? hint
      : androidCC
        ? "Check the NDK compiler in ANDROID_NDK_HOME."
        : "Install a C compiler or set CC to its path.",
  )
  verifyTarget(binary, target)
}

function verifyTarget(binary: string, target: NativeTarget) {
  if (targetOf(readFileSync(binary)) !== target)
    throw new BuildError(
      "ERR_BLOOD_TARGET",
      `The linked addon does not match ${target}. Check the C compiler and target libraries.`,
    )
}
