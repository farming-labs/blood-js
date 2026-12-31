import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build, buildWasm, collectArtifacts } from "@farming-labs/blood-js"
import { platformTag } from "../dist/compiler.js"
import { targetOf } from "../dist/targets.js"

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
const entry = fileURLToPath(new URL("../examples/math.blood", import.meta.url))

test("native target selection rejects unsupported or incompatible requests before writing", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-target-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const options = { entry, outDir: join(dir, "result") }
  for (const target of [
    "linux-x64",
    "linux-ia32-gnu",
    "win32-ia32",
    "android-x64",
    "../bad",
    null,
    42,
    "",
  ]) {
    assert.throws(() => build({ ...options, target }), { code: "ERR_BLOOD_TARGET" })
  }
  assert.throws(() => buildWasm({ ...options, target: platformTag() }), {
    code: "ERR_BLOOD_TARGET",
  })
  for (const args of [
    ["build", entry, "--wasm"],
    ["types", entry],
    ["build", entry, "--target", "bogus"],
  ]) {
    const result = spawnSync(
      process.execPath,
      [cli, ...args, ...(args.includes("bogus") ? [] : ["--target", "linux-x64-gnu"])],
      { cwd: dir, encoding: "utf8" },
    )
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /target/i)
  }
  assert.equal(existsSync(options.outDir), false)
})

test("a missing cross compiler fails before building for the wrong host", (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-target-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const out = join(root, "out")
  const target = platformTag() === "linux-arm64-gnu" ? "linux-x64-gnu" : "linux-arm64-gnu"
  const result = spawnSync(process.execPath, [cli, "build", entry, "-o", out, "--target", target], {
    env: { ...process.env, ZIG: join(root, "missing-zig") },
    encoding: "utf8",
  })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /ZIG/)
  assert.equal(existsSync(out), false)
})

test("Windows cross builds require an explicitly prepared SDK before compilation", (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-win-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const out = join(root, "out")
  for (const target of ["win32-x64", "win32-arm64"]) {
    for (const sdk of ["", root]) {
      const result = spawnSync(
        process.execPath,
        [cli, "build", entry, "--target", target, "-o", out],
        {
          env: { ...process.env, BLOOD_WINDOWS_SDK: sdk, BLOOD_BIN: join(root, "missing") },
          encoding: "utf8",
        },
      )
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /BLOOD_WINDOWS_SDK/)
      if (sdk) assert.match(result.stderr, /node\.lib/)
      assert.deepEqual(readdirSync(root), [])
    }
  }
})

test("Intel macOS builds produce a standalone Node bundle or reject a missing macOS SDK", (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood intel-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const target = "darwin-x64"
  const options = { entry, target, async: ["sum"], outDir: join(root, "intel") }
  if (process.platform !== "darwin") {
    assert.throws(() => build(options), { code: "ERR_BLOOD_TARGET", message: /macOS/ })
    assert.deepEqual(readdirSync(root), [])
    return
  }
  const result = build(options)
  const bytes = readFileSync(result.binary)
  assert.equal(targetOf(bytes), target)
  assert.equal(bytes.includes(Buffer.from(root)), false)
  const symbols = execFileSync("nm", ["-gjU", result.binary], { encoding: "utf8" })
  assert.deepEqual(symbols.trim().split("\n").sort(), [
    "_napi_register_module_v1",
    "_node_api_module_get_api_version_v1",
  ])
  const libs = execFileSync("otool", ["-L", result.binary], { encoding: "utf8" })
  assert.doesNotMatch(libs, /libbridge|@rpath|@loader_path/)
  const combined = collectArtifacts({ inputs: [options.outDir], outDir: join(root, "combined") })
  assert.deepEqual(readFileSync(combined.binaries[target]), bytes)
  assert.deepEqual(readdirSync(root).sort(), ["combined", "intel"])
})
