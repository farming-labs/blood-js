import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const entry = join(import.meta.dirname, "../examples/slices.blood")

test("returning a Blood slice gives JS its own container", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-slices-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const node = build({ entry, release: true, outDir: join(dir, "node") })
  const wasm = buildWasm({ entry, outDir: join(dir, "web") })
  const native = createRequire(import.meta.url)(node.binary)
  const web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  for (const api of [native, web]) {
    const input = Uint8Array.of(200, 11, 22, 33, 44, 250).subarray(1, 5)
    const view = api.range(input, 1n, 3n)
    assert.equal(Buffer.isBuffer(view), api === native)
    assert.deepEqual([...view], [22, 33])
    assert.equal(view.byteLength, 2)
    const whole = api.copy(input)
    assert.notEqual(whole.buffer, input.buffer)
    whole.fill(7)
    assert.equal(input[2], 33)
    assert.equal(api.range(input, 4n, 4n).length, 0)
    structuredClone(input.buffer, { transfer: [input.buffer] })
    assert.deepEqual([...view], [22, 33])
    const row = Int32Array.of(1, 2, -3, 4).subarray(1)
    const tail = api.tail(row, 1n)
    row.fill(0)
    assert.deepEqual(tail, Int32Array.of(-3, 4))
  }
  assert.throws(() => native.range(Buffer.alloc(1), 0n, 2n), { code: "ERR_BLOOD_TRAP" })
  assert.deepEqual(native.copy(Buffer.of(42)), Buffer.of(42))
  const queued = build({ entry, async: ["range"], outDir: join(dir, "worker"), release: true })
  const api = createRequire(import.meta.url)(queued.binary)
  const data = Uint8Array.of(1, 2, 3, 4).subarray(1)
  const pending = api.range(data, 1n, 3n)
  structuredClone(data.buffer, { transfer: [data.buffer] })
  assert.deepEqual(await pending, Buffer.of(3, 4))
  assert.match(readFileSync(queued.types, "utf8"), /Promise<globalThis\.Uint8Array>/)
  assert.match(generateTypes({ entry }), /tail\(.*\): globalThis\.Int32Array/)
})

test("a returned slice still needs a matching input and a valid Blood borrow", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-short-borrow-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const entry = join(dir, "invalid.blood")
  writeFileSync(entry, "namespace invalid\npub fn bad(bytes:[u8])->[u16] { [] }")
  assert.throws(() => generateTypes({ entry }), /\[u16\]/)
  writeFileSync(
    entry,
    "namespace invalid\npub fn bad(bytes:[u8])->[u8] { let local = bytes.to_vec(); local[0..] }",
  )
  assert.throws(
    () => build({ entry, outDir: join(dir, "out") }),
    /view_escapes|borrows .*past its scope/,
  )
})
