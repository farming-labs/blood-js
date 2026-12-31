import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"
import { renderAddon } from "../dist/addon.js"

const fixture = fileURLToPath(new URL("../examples/inplace.blood", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "blood-js-inplace-"))
after(() => rmSync(dir, { force: true, recursive: true }))

test("mutable slices are exclusive synchronous inputs even with CLI async selection", () => {
  const code = readFileSync(fixture, "utf8")
  const addon = renderAddon(parseModule(code), new Set())
  assert.match(addon, /bj_borrow_array\(env, argv\[1\]/)
  assert.doesNotMatch(addon, /bj_read_array\(env, argv\[/)
  assert.throws(() => generateTypes({ entry: fixture, async: ["copyInto"] }), {
    code: "ERR_BLOOD_ASYNC",
  })
  assert.throws(() => build({ entry: fixture, outDir: join(dir, "worker"), async: ["fill"] }), {
    code: "ERR_BLOOD_ASYNC",
  })
  for (const declaration of [
    "pub fn f(mut x:i32) {}",
    "pub fn f(mut x:Vec<u8>) {}",
    "pub fn f(mut x:[u8], notify: () -> bool) {}",
    "pub struct Record { pub x:i32 }\npub fn f(mut x:[u8], item:Record) {}",
    "/// @js async\npub fn f(mut x:[u8]) {}",
    "pub struct X { priv x:i32 }\npub fn X.new()->X{}\npub fn X.f(x:X,mut bytes:[u8]) {}",
  ])
    assert.throws(() => parseModule("namespace invalid\n" + declaration), /mut/i, declaration)
})

test("native and Wasm writes stay in disjoint views, including on an error", async () => {
  const entry = join(dir, "inplace.blood")
  writeFileSync(
    entry,
    readFileSync(fixture, "utf8") +
      `
pub fn swap(mut a:[i32], mut b:[i32]) {
    let temp = a[0u64]
    a[0u64] = b[0u64]
    b[0u64] = temp
}

pub fn add_two(a:[u8], b:[u8], mut target:[i16]) {
    target[0u64] = a[0u64].to_i16() + b[0u64].to_i16()
}

pub fn change(mut x:[u8], should_trap:bool) -> Result<u8,str> {
    x[0u64] = 42u8
    assert !should_trap
    .Err("after writing")
}
`,
  )
  const n = build({ entry, release: true, outDir: join(dir, "node") })
  const native = createRequire(import.meta.url)(n.binary)
  const w = buildWasm({ entry, outDir: join(dir, "web") })
  const web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
  for (const types of [n.types, w.types]) {
    const declaration = readFileSync(types, "utf8")
    assert.match(declaration, /Mutates target in place\./)
    assert.match(
      declaration,
      /copyInto\(source: globalThis.Uint8Array, target: globalThis.Uint8Array\): bigint/,
    )
  }
  for (const api of [native, web]) {
    const bytes = Buffer.from([0, 20, 22, 0, 0, 9])
    const left = bytes.subarray(1, 3)
    const right = bytes.subarray(3, 5)
    assert.equal(api.copyInto(left, right), 2n)
    assert.deepEqual([...bytes], [0, 20, 22, 20, 22, 9])
    assert.equal(api.copyInto(left.subarray(0, 0), left), 0n)
    assert.throws(() => api.copyInto(left, right.subarray(0, 1)), { code: "ERR_BLOOD_RESULT" })
    for (const [src, dst] of [
      [left, left],
      [left, bytes.subarray(2, 4)],
      [bytes.subarray(2, 4), left],
    ]) {
      assert.throws(() => api.copyInto(src, dst), { code: "ERR_INVALID_ARG_TYPE" })
    }
    assert.deepEqual([...bytes], [0, 20, 22, 20, 22, 9])
    const array = Int32Array.of(-2, 7)
    assert.throws(() => api.swap(array, array), { code: "ERR_INVALID_ARG_TYPE" })
    api.swap(array.subarray(0, 1), array.subarray(1))
    assert.deepEqual([...array], [7, -2])
    const units = Int16Array.of(0, 0)
    const first = new Uint8Array(units.buffer, 1, 1)
    first[0] = 21
    assert.throws(() => api.add_two(first, first, units), { code: "ERR_INVALID_ARG_TYPE" })
    api.add_two(first, first, units.subarray(1))
    assert.equal(units[1], 42)
    const detached = new Uint8Array(2)
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    for (const bad of [
      detached,
      new Uint8Array(new SharedArrayBuffer(3)),
      new Uint16Array(1),
      null,
    ])
      assert.throws(() => api.fill(bad, 1), { code: "ERR_INVALID_ARG_TYPE" })
    Object.defineProperties(right, {
      byteOffset: { value: 0 },
      length: { value: 500 },
      buffer: { value: null },
    })
    api.fill(right, 99)
    assert.deepEqual([...bytes], [0, 20, 22, 99, 99, 9])
    const large = Buffer.alloc(1048577)
    const source = Buffer.alloc(1048576, 200)
    assert.equal(api.copyInto(source, large), 1048576n)
    assert.deepEqual(large.subarray(0, -1), source)
    assert.equal(large.at(-1), 0)
    assert.throws(() => api.change(left, false), { code: "ERR_BLOOD_RESULT" })
    assert.equal(bytes[1], 42)
    bytes[1] = 0
    assert.throws(() => api.change(left, true), { code: "ERR_BLOOD_TRAP" })
    assert.equal(bytes[1], 42)
  }
  const afterTrap = new Uint8Array(1)
  native.fill(afterTrap, 43)
  assert.equal(afterTrap[0], 43)
})
