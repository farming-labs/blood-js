import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { build } from "blood-js"
import { renderAddon } from "../dist/addon.js"
import { parseModule } from "../dist/signatures.js"

const copy = "pub fn copy(data: [u8]) -> Vec<u8> { data.to_vec() }"
const callback =
  "pub fn after_call(data: [u8], notify: () -> bool) -> Vec<u8> { assert notify(); data.to_vec() }"
const getter = `pub struct Check { pub ready: bool }
pub fn after_read(data: [u8], check: Check) -> Vec<u8> { assert check.ready; data.to_vec() }`

test("only plain synchronous input slices use the caller's storage", () => {
  const generate = (code, workers = []) =>
    renderAddon(parseModule("namespace views\n" + code), new Set(workers))
  assert.match(generate(copy), /bj_borrow_array\(env, argv\[0\]/)
  assert.doesNotMatch(generate(copy), /free\(v0\.data\)/)
  assert.match(generate("pub fn f(a:[f64],b:f64)->f64 { b }"), /bj_borrow_array\(env, argv\[0\]/)
  for (const addon of [
    generate(copy, ["copy"]),
    generate(callback),
    generate(getter),
    generate("pub fn f(data:Vec<u8>) {}"),
  ]) {
    assert.match(addon, /bj_read_array\(env, argv\[0\]/)
    assert.doesNotMatch(addon, /bj_borrow_array/)
  }
})

test("views honor offsets and snapshots survive reentrant detachment", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-views-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const entry = join(dir, "views.blood")
  writeFileSync(
    entry,
    ["namespace views", copy, copy.replace("copy", "queued"), callback, getter].join("\n"),
  )
  const api = createRequire(import.meta.url)(
    build({ entry, outDir: join(dir, "out"), release: true, async: ["queued"] }).binary,
  )
  const view = () => Uint8Array.of(1, 20, 22, 0).subarray(1, 3)
  const expected = Buffer.from([20, 22])
  const bytes = view()
  const output = api.copy(bytes)
  bytes.fill(0)
  assert.deepEqual(output, expected)
  assert.deepEqual(api.copy(new Uint8Array()), Buffer.alloc(0))
  for (const bad of [
    new Uint16Array(1),
    new Uint8Array(new SharedArrayBuffer(2)),
    null,
    new DataView(new ArrayBuffer(4)),
  ]) {
    assert.throws(() => api.copy(bad), { code: "ERR_INVALID_ARG_TYPE" })
  }
  function detach(v) {
    structuredClone(v.buffer, { transfer: [v.buffer] })
    assert.equal(v.length, 0)
    return true
  }
  const a = view(),
    b = view(),
    c = view()
  assert.deepEqual(
    api.after_call(a, () => detach(a)),
    expected,
  )
  assert.deepEqual(
    api.after_read(b, {
      get ready() {
        return detach(b)
      },
    }),
    expected,
  )
  const pending = api.queued(c)
  detach(c)
  assert.deepEqual(await pending, expected)
  assert.throws(() => api.copy(c), { code: "ERR_INVALID_ARG_TYPE" })
})

test("synchronous vector results go straight to host storage and workers stage a copy", () => {
  const mod = parseModule("namespace views\n" + copy)
  const sync = renderAddon(mod, new Set())
  assert.match(sync, /BJ_OUTPUT_ARRAY/)
  assert.doesNotMatch(sync, /free\(v\d+\.bytes\.data\)/)
  const worker = renderAddon(mod, new Set(["copy"]))
  assert.doesNotMatch(worker, /BJ_OUTPUT_ARRAY/)
  assert.match(worker, /free\(call->v\d+\.bytes\.data\)/)
})

test("large synchronous buffers own their bytes across calls, absence and errors", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-results-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const entry = join(dir, "copy.blood")
  writeFileSync(
    entry,
    [
      "namespace copies",
      copy,
      "pub fn maybe(data:[u8], ok:bool) -> Option<Vec<u8>> { if ok { .Some(data.to_vec()) } else { .None } }",
      'pub fn checked(data:[u8], ok:bool) -> Result<Vec<u8>,str> { if ok { .Ok(data.to_vec()) } else { .Err("bad") } }',
    ].join("\n"),
  )
  const api = createRequire(import.meta.url)(
    build({ entry, outDir: join(dir, "out"), release: true }).binary,
  )
  const bytes = Buffer.alloc(1048591, 164).subarray(3, 1048588)
  const output = api.copy(bytes)
  assert.ok(Buffer.isBuffer(output))
  assert.deepEqual(output, bytes)
  bytes.fill(42)
  assert.equal(api.maybe(bytes, false), null)
  assert.throws(() => api.checked(bytes, false), { code: "ERR_BLOOD_RESULT" })
  for (const f of [api.maybe, api.checked]) {
    const value = f(bytes, true)
    assert.deepEqual(value, bytes)
    value.fill(100)
    assert.equal(bytes[0], 42)
    assert.equal(output[0], 164)
  }
})
