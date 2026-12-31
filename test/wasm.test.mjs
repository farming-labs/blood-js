import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm } from "@farming-labs/blood-js"

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
let root, entry, output, instantiate, bytes

before(async () => {
  root = mkdtempSync(join(tmpdir(), "blood-js-wasm-"))
  entry = join(root, "test.blood")
  writeFileSync(
    entry,
    readFileSync(new URL("./fixtures/native.blood", import.meta.url), "utf8") +
      `
pub fn flag(x: Option<bool>) -> Option<bool> { x }
pub fn maybe(x: Option<u64>) -> Option<u64> { x }
`,
  )
  output = buildWasm({ entry, outDir: join(root, "web"), release: true })
  const module = await import(pathToFileURL(output.esm))
  assert.equal(fileURLToPath(module.url), realpathSync(output.binary))
  bytes = readFileSync(module.url)
  instantiate = module.instantiate
})

after(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

test("the browser module preserves native types, arity, and numeric limits", async () => {
  const m = await instantiate(bytes)
  assert.equal(m.add(20, 22), 42)
  assert.equal(m.unsigned(2 ** 32 - 1), 2 ** 32 - 1)
  assert.equal(m.unsigned64(2n ** 64n - 1n), 2n ** 64n - 1n)
  assert.equal(m.signed64(-(2n ** 63n)), -(2n ** 63n))
  assert.equal(m.invert(false), true)
  assert.equal(m.single(1 / 3), Math.fround(1 / 3))
  assert.equal(m.double(1 / 3), 1 / 3)
  assert.equal(m.flag(null), null)
  assert.equal(m.flag(false), false)
  assert.equal(m.maybe(null), null)
  assert.equal(m.maybe(0n), 0n)
  assert.equal(m.maybe(2n ** 64n - 1n), 2n ** 64n - 1n)
  assert.equal(m.check(true), undefined)
  assert.throws(() => m.add(1), { code: "ERR_INVALID_ARG_COUNT" })
  for (const invalid of [
    () => m.flag(undefined),
    () => m.unsigned64(1),
    () => m.invert(0),
    () => m.copy([1]),
    () => m.echo(42),
  ]) {
    assert.throws(invalid, { code: "ERR_INVALID_ARG_TYPE" })
  }
  for (const invalid of [
    () => m.add(0.1, 0),
    () => m.unsigned(-1),
    () => m.unsigned64(2n ** 64n),
    () => m.maybe(-1n),
    () => m.single(Number.MAX_VALUE),
    () => m.double(NaN),
  ]) {
    assert.throws(invalid, { code: "ERR_OUT_OF_RANGE" })
  }
  assert.equal(m.add(2, 40), 42)
})

test("byte results outlive scratch buffers, including after memory growth", async () => {
  const m = await instantiate(bytes)
  const input = Uint8Array.of(1, 0, 255, 0)
  const first = m.copy(input.subarray(1, 3))
  input.fill(4)
  for (const text of ["", "\uFEFFone\0two", "ሰላም", "海".repeat(512 * 1024)]) {
    assert.equal(m.echo(text), text)
  }
  assert.deepEqual([...first], [0, 255])
  assert.deepEqual([...m.copy(new Uint8Array())], [])
  assert.equal(m.queued_text("世界", 42n), "42 世界")
  const detached = new Uint8Array([1])
  structuredClone(detached, { transfer: [detached.buffer] })
  for (const invalid of [detached, new Uint8Array(new SharedArrayBuffer(1)), new Int8Array(1)]) {
    assert.throws(() => m.copy(invalid), { code: "ERR_INVALID_ARG_TYPE" })
  }
})

test("a trap closes just that instance and fresh instances work", async () => {
  const m = await instantiate(bytes)
  assert.throws(
    () => m.queued_copy(new Uint8Array(3), false),
    (error) => {
      assert.equal(error.code, "ERR_BLOOD_TRAP")
      assert.ok(error.cause instanceof WebAssembly.RuntimeError)
      return true
    },
  )
  assert.throws(() => m.add(20, 22), { code: "ERR_BLOOD_CLOSED" })
  assert.equal((await instantiate(bytes)).add(20, 22), 42)
  await assert.rejects(instantiate(new Uint8Array()), WebAssembly.CompileError)
})

test("WebAssembly is a separate target with its own declarations and no Node worker options", () => {
  assert.throws(() => build({ entry, outDir: output.outDir }), { code: "ERR_BLOOD_OUTPUT" })
  assert.throws(() => buildWasm({ entry, outDir: output.outDir, async: ["add"] }), {
    code: "ERR_BLOOD_ASYNC",
  })
  const args = [cli, "build", entry, "--wasm", "--async", "add"]
  assert.equal(spawnSync(process.execPath, args, { cwd: root }).status, 2)
  writeFileSync(
    join(root, "consumer.mts"),
    `
import { instantiate, url } from "./web/index.js"
const math = await instantiate(await (await fetch(url)).arrayBuffer())
const a: number = math.add(20,22)
const b: bigint | null = math.maybe(1n)
// @ts-expect-error A missing value must be explicit.
math.flag()
`,
  )
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc")
  execFileSync(
    process.execPath,
    [tsc, "--strict", "--noEmit", "--module", "nodenext", "--target", "es2022", "consumer.mts"],
    { cwd: root },
  )
})

test("the CLI can build a standalone module without system imports", async () => {
  writeFileSync(join(root, "demo.blood"), "namespace demo\npub fn answer() -> i32 { 42 }")
  execFileSync(process.execPath, [cli, "build", "demo.blood", "--wasm"], { cwd: root })
  const compiled = await import(pathToFileURL(join(root, "dist/index.js")))
  const data = readFileSync(compiled.url)
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(data)), [])
  assert.equal((await compiled.instantiate(data)).answer(), 42)
})
