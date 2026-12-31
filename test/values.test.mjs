import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm } from "@farming-labs/blood-js"

const arrays = {
  i8: Int8Array,
  u8: Uint8Array,
  i16: Int16Array,
  u16: Uint16Array,
  i32: Int32Array,
  u32: Uint32Array,
  i64: BigInt64Array,
  u64: BigUint64Array,
  f32: Float32Array,
  f64: Float64Array,
}
const root = mkdtempSync(join(tmpdir(), "blood-js-values-"))
const entry = join(root, "values.blood")
let native, web

before(async () => {
  writeFileSync(
    entry,
    `namespace values
${Object.keys(arrays)
  .map(
    (t) => `
pub fn copy_${t}(data: [${t}]) -> Vec<${t}> { data.to_vec() }
pub fn owned_${t}(data: Vec<${t}>) -> Vec<${t}> { data.clone() }
pub fn single_${t}(n: ${t}) -> ${t} { n }`,
  )
  .join("\n")}
pub fn queued(data: [i16]) -> Vec<i16> { data.to_vec() }
pub fn nullable(data: Option<Vec<u16>>) -> Option<Vec<u16>> { data.clone() }
pub fn label(text: Option<str>) -> Option<str> { text.clone() }
pub fn find(ok: bool) -> Option<Vec<u16>> {
    if ok { .Some([0u16,65535u16].to_vec()) } else { .None }
}
pub fn divide(a: i32, b: i32) -> Result<i32, str> {
    if b == 0 { return .Err("bad divisor") }
    .Ok(a / b)
}
pub fn text_error(ok: bool) -> Result<str, str> {
    if ok { .Ok("good") } else { .Err("bad") }
}
@derive(Show)
pub enum Fault { BadInput }
pub fn checked(n: i32) -> i32 fails { Fault } {
    if n < 0 { fail .BadInput }
    n
}
`,
  )
  const n = build({
    entry,
    outDir: join(root, "node"),
    release: true,
    async: ["queued", "text_error", "nullable"],
  })
  native = createRequire(import.meta.url)(n.binary)
  const w = buildWasm({ entry, outDir: join(root, "web"), release: true })
  web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
})
after(() => rmSync(root, { recursive: true, force: true }))

for (const target of ["native", "web"]) {
  const get = () => (target === "native" ? native : web)
  test(target + " accepts owned vectors and distinguishes empty optional inputs", async () => {
    const m = get()
    for (const [key, View] of Object.entries(arrays)) {
      const big = key === "i64" || key === "u64"
      const input = View.from(big ? [0n, 2n, 5n, 0n] : [0, 2, 5, 0])
      const copy = m["owned_" + key](input.subarray(1, 3))
      input.fill(big ? 0n : 0)
      assert.deepEqual([...copy], big ? [2n, 5n] : [2, 5])
    }
    assert.equal(await m.nullable(null), null)
    assert.deepEqual(await m.nullable(new Uint16Array()), new Uint16Array())
    const source = Uint16Array.of(0, 42, 0)
    const work = m.nullable(source.subarray(1, 2))
    structuredClone(source, { transfer: [source.buffer] })
    assert.deepEqual(await work, Uint16Array.of(42))
    for (const input of [
      source,
      new Uint16Array(new SharedArrayBuffer(2)),
      Uint8Array.of(1),
      undefined,
    ]) {
      await assert.rejects(async () => m.nullable(input), { code: "ERR_INVALID_ARG_TYPE" })
    }
  })
  test(target + " validates narrow integers and numeric views without losing offsets", () => {
    const m = get()
    for (const [type, ArrayType] of Object.entries(arrays)) {
      const big = type === "i64" || type === "u64"
      const view = new ArrayType(big ? [0n, 1n, -1n, 0n] : [0, 1, -1, 0]).subarray(1, 3)
      const copy = m["copy_" + type]
      const result = copy(view)
      assert.ok(result instanceof ArrayType, type)
      assert.deepEqual([...result], [...view])
      view.fill(big ? 0n : 0)
      assert.equal(result[0], big ? 1n : 1)
      assert.equal(copy(new ArrayType()).length, 0)
      assert.throws(() => copy(new DataView(new ArrayBuffer(8))), { code: "ERR_INVALID_ARG_TYPE" })
      assert.throws(() => copy(type === "u8" ? new Int8Array(1) : new Uint8Array(1)), {
        code: "ERR_INVALID_ARG_TYPE",
      })
      assert.throws(() => copy(new ArrayType(new SharedArrayBuffer(8))), {
        code: "ERR_INVALID_ARG_TYPE",
      })
      const detached = new ArrayType(3)
      structuredClone(detached, { transfer: [detached.buffer] })
      assert.throws(() => copy(detached), { code: "ERR_INVALID_ARG_TYPE" })
    }
    for (const [type, min, max] of [
      ["i8", -128, 127],
      ["u8", 0, 255],
      ["i16", -32768, 32767],
      ["u16", 0, 65535],
    ]) {
      const echo = m["single_" + type]
      assert.equal(echo(min), min)
      assert.equal(echo(max), max)
      for (const bad of [max + 1, min - 1, 0.5])
        assert.throws(() => echo(bad), { code: "ERR_OUT_OF_RANGE" })
    }
  })
  test(target + " distinguishes absent strings and arrays from empty values", () => {
    const m = get()
    for (const x of [null, "", "A\0B", "世界"]) assert.equal(m.label(x), x)
    assert.throws(() => m.label(undefined), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(m.find(false), null)
    assert.deepEqual(m.find(true), new Uint16Array([0, 65535]))
  })
  test(target + " propagates declared errors and leaves the next call usable", async () => {
    const m = get()
    assert.throws(() => m.divide(10, 0), { code: "ERR_BLOOD_RESULT", message: "bad divisor" })
    assert.equal(m.divide(84, 2), 42)
    assert.throws(() => m.checked(-1), { code: "ERR_BLOOD_RESULT", message: /BadInput/ })
    assert.equal(m.checked(12), 12)
    if (target === "native")
      await assert.rejects(m.text_error(false), { code: "ERR_BLOOD_RESULT", message: "bad" })
    else assert.throws(() => m.text_error(false), { code: "ERR_BLOOD_RESULT", message: "bad" })
    assert.equal(await m.text_error(true), "good")
  })
}
test("async jobs own the selected typed array slice", async () => {
  const a = Int16Array.of(1, -22, 42, 1)
  const result = native.queued(a.subarray(1, 3))
  a.fill(0)
  assert.deepEqual(await result, Int16Array.of(-22, 42))
})
