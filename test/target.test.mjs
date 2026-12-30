import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build, buildWasm } from "blood-js"
import { platformTag } from "../dist/compiler.js"

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
const entry = fileURLToPath(new URL("../examples/math.blood", import.meta.url))

test("native target selection rejects unsupported or incompatible requests before writing", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-target-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const options = { entry, outDir: join(dir, "result") }
  for (const target of ["linux-x64", "linux-ia32-gnu", "win32-x64", "../bad", null, 42, ""]) {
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
