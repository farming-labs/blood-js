import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { runInNewContext } from "node:vm"
import { build, buildWasm } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-arrays-"))
const require = createRequire(import.meta.url)
const typedRows = {
  i8: Int8Array.of(-128, 0, 127),
  i16: Int16Array.of(-32768, 0, 32767),
  u16: Uint16Array.of(0, 65535),
  u32: Uint32Array.of(0, 4294967295),
  u64: BigUint64Array.of(0n, (1n << 64n) - 1n),
  f64: Float64Array.of(-0, NaN, Infinity, -Infinity, Math.PI),
}
let native, web
after(() => rmSync(dir, { recursive: true, force: true }))
before(async () => {
  const entry = join(dir, "arrays.blood")
  const code =
    readFileSync(new URL("../examples/arrays.blood", import.meta.url), "utf8") +
    `
pub fn cube(values: Option<Vec<Vec<Vec<f32>>>>) -> Option<Vec<Vec<Vec<f32>>>> { values.clone() }
pub fn maybe(rows: Option<Vec<Reading>>) -> Option<Vec<Reading>> { rows.clone() }
/// @js types=Vec<Vec<u8>> name=bytes
pub fn echo<T: Clone>(values: T) -> T { values.clone() }
/// @js types=Vec<i32> name=pixels
pub fn batch<T: Clone>(values: Vec<T>) -> Vec<T> { values.clone() }
pub enum Unit { Celsius, Fahrenheit }
pub struct Group {
  pub unit: Unit
  pub enabled: bool
  pub rows: Vec<Reading>
  pub grid: Option<Vec<Vec<u64>>>
  pub limits: (i64, f64)
}
pub fn groups(g: Vec<Group>) -> Vec<Group> { g.clone() }
pub struct Document {
  pub payload: std.json.Value
  pub tags: Vec<str>
  pub active: Option<bool>
}
pub fn documents(items: Vec<Vec<Document>>) -> Vec<Vec<Document>> { items.clone() }
pub fn snapshot(bytes: [u8], items: Vec<Reading>) -> Vec<u8> { bytes.to_vec() }
pub struct Container { pub payload: JSValue, pub children: Vec<JSValue> }
pub fn containers(items: Vec<Container>) -> Vec<Container> { items.clone() }
pub fn first(items: Vec<JSValue>) -> JSValue { items[0] }
pub fn first_slot(items: Vec<JSValue>) -> u64 { items[0].slot }
pub fn forged(slot: u64) -> Vec<JSValue> {
    let items = std.Vec.new<JSValue>()
    items.push(JSValue { slot })
    items
}
${Object.keys(typedRows)
  .map((type) => `pub fn rows_${type}(v: Vec<Vec<${type}>>) -> Vec<Vec<${type}>> { v.clone() }`)
  .join("\n")}
`
  writeFileSync(entry, code)
  const wasm = buildWasm({ entry, outDir: join(dir, "web") })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  writeFileSync(
    entry,
    code +
      `
/// @js async
pub fn queued(items: Vec<Reading>) -> Vec<Reading> { items.clone() }
/// @js async
pub fn queued_values(items: Vec<JSValue>) -> Vec<JSValue> { items.clone() }
`,
  )
  native = require(build({ entry, outDir: join(dir, "native"), release: true }).binary)
})

const lo = -(1n << 63n)
const hi = (1n << 64n) - 1n
const reading = () => ({
  id: hi,
  label: "ሰላም\0海",
  samples: Int16Array.of(7, -32768, 32767, 8).subarray(1, 3),
  note: null,
})
for (const runtime of ["native", "web"]) {
  test(runtime + " keeps heterogeneous array elements in the current invocation", () => {
    const api = runtime === "native" ? native : web
    const cycle = {}
    cycle.self = cycle
    const values = [
      Symbol("opaque"),
      undefined,
      null,
      false,
      0,
      -0,
      NaN,
      1n << 90n,
      () => {},
      cycle,
      new Map(),
      new Uint16Array(2),
    ]
    const out = api.values(values)
    assert.notEqual(out, values)
    assert.equal(out.length, values.length)
    values.forEach((v, i) => assert.ok(Object.is(out[i], v)))
    assert.equal(api.first(values), values[0])
    const [container] = api.containers([{ payload: cycle, children: values }])
    assert.equal(container.payload, cycle)
    values.forEach((v, i) => assert.ok(Object.is(container.children[i], v)))
    for (const slot of [0n, hi, api.first_slot(values)])
      assert.throws(() => api.forged(slot), { code: "ERR_BLOOD_VALUE" })
    assert.throws(() => api.values(Array(1)), { code: "ERR_INVALID_ARG_TYPE" })
    assert.deepEqual(api.values([undefined]), [undefined])
  })

  test(runtime + " preserves ragged typed rows, offsets and absent vectors", () => {
    const api = runtime === "native" ? native : web
    const rows = [BigInt64Array.of(-1n, lo, -lo - 1n, 2n).subarray(1, 3), new BigInt64Array()]
    const foreign = runInNewContext("BigInt64Array.of(12n, 34n, 56n).subarray(1, 2)")
    assert.deepEqual(api.rows([foreign]), [BigInt64Array.of(34n)])
    const out = api.rows(rows)
    assert.deepEqual(out, rows)
    assert.notEqual(out[0].buffer, rows[0].buffer)
    assert.equal(api.row_length(rows, 0n), 2n)
    assert.equal(api.row_length(rows, 1n), 0n)
    assert.equal(api.row_length(rows, 2n), null)
    assert.deepEqual(api.rows([]), [])
    assert.equal(api.cube(null), null)
    assert.deepEqual(api.cube([]), [])
    const nested = [[], [Float32Array.of(-0, NaN, Infinity), new Float32Array()]]
    assert.deepEqual(api.cube(nested), nested)
    const bytes = Uint8Array.of(5, 0, 255, 4).subarray(1, 3)
    const [row] = api.bytes([bytes])
    assert.ok(row instanceof Uint8Array)
    assert.deepEqual([...row], [0, 255])
    assert.deepEqual(api.pixels([Int32Array.of(-42)]), [Int32Array.of(-42)])
    for (const [type, data] of Object.entries(typedRows)) {
      const rows = [data.subarray(1), new data.constructor(), data]
      assert.deepEqual(api["rows_" + type](rows), rows)
    }
    const large = new Uint8Array(131073).fill(17)
    assert.deepEqual(new Uint8Array(api.bytes([large])[0]), large)
  })

  test(runtime + " snapshots arrays and record fields once", () => {
    const api = runtime === "native" ? native : web
    assert.equal(api.maybe(null), null)
    assert.deepEqual(api.maybe([]), [])
    const item = reading()
    let reads = 0
    const input = Object.defineProperty([], 0, {
      get() {
        reads++
        return {
          ...item,
          get note() {
            reads++
            structuredClone(item.samples.buffer, { transfer: [item.samples.buffer] })
            return "ok"
          },
        }
      },
    })
    assert.deepEqual(api.readings(input), [{ ...reading(), note: "ok" }])
    assert.equal(reads, 2)
    const group = {
      unit: "Celsius",
      enabled: true,
      rows: [reading()],
      grid: [BigUint64Array.of(hi)],
      limits: [lo, -0],
    }
    const groups = [group, { ...group, enabled: false, grid: null, rows: [] }]
    assert.deepEqual(api.groups(groups), groups)
    const documents = [
      [],
      [
        { payload: { a: ["hi", 3] }, tags: ["one"], active: false },
        { payload: null, tags: [], active: null },
      ],
    ]
    assert.deepEqual(api.documents(documents), documents)
    const bytes = Uint8Array.of(4, 7)
    const other = {
      ...reading(),
      get id() {
        structuredClone(bytes.buffer, { transfer: [bytes.buffer] })
        return 1n
      },
    }
    assert.deepEqual([...api.snapshot(bytes, [other])], [4, 7])
    const error = new Error("getter")
    assert.throws(
      () =>
        api.readings([
          {
            ...reading(),
            get label() {
              throw error
            },
          },
        ]),
      (e) => e === error,
    )
    assert.deepEqual(api.readings([reading()]), [reading()])
  })

  test(runtime + " rejects mismatches, holes and overflow before calling Blood", () => {
    const api = runtime === "native" ? native : web
    const detached = new BigInt64Array(1)
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    const shared = new BigInt64Array(new SharedArrayBuffer(8))
    Object.setPrototypeOf(shared.buffer, ArrayBuffer.prototype)
    for (const bad of [
      null,
      undefined,
      {},
      Array(1),
      [null],
      [[]],
      [detached],
      [new BigUint64Array()],
      [Object.setPrototypeOf(BigUint64Array.of(hi), BigInt64Array.prototype)],
      [Object.create(BigInt64Array.prototype)],
      [new BigInt64Array(new SharedArrayBuffer(8))],
      [shared],
    ])
      assert.throws(() => api.rows(bad), { code: "ERR_INVALID_ARG_TYPE" })
    for (const bad of [
      null,
      undefined,
      Array(1),
      [null],
      [{}],
      [Object.create(reading())],
      [{ ...reading(), id: 5 }],
      [{ ...reading(), samples: new Uint16Array() }],
    ])
      assert.throws(() => api.readings(bad), { code: "ERR_INVALID_ARG_TYPE" })
    for (const id of [-1n, hi + 1n])
      assert.throws(() => api.readings([{ ...reading(), id }]), { code: "ERR_OUT_OF_RANGE" })
    assert.throws(() => api.cube([[new Float64Array()]]), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => api.documents([[{ payload: {}, tags: ["a", false], active: null }]]), {
      code: "ERR_INVALID_ARG_TYPE",
    })
    assert.throws(() => api.documents([[{ payload: {}, tags: [], active: undefined }]]), {
      code: "ERR_INVALID_ARG_TYPE",
    })
    const shadowed = Object.defineProperties(BigInt64Array.of(0n, lo, hi).subarray(1, 2), {
      byteOffset: { value: 0 },
      length: { value: 999 },
    })
    assert.deepEqual(api.rows([shadowed]), [BigInt64Array.of(lo)])
    assert.deepEqual(api.rows([BigInt64Array.of(1n)]), [BigInt64Array.of(1n)])
    assert.deepEqual(api.readings([reading()]), [reading()])
  })
}

test("a worker owns its snapshot and both packages declare typed rows", async () => {
  const obj = { count: 1 }
  const list = [obj, undefined]
  const pending = native.queued_values(list)
  list.splice(0, 2)
  obj.count = 2
  const result = await pending
  assert.equal(result[0], obj)
  assert.equal(result[0].count, 2)
  assert.equal(result.length, 2)
  assert.equal(result[1], undefined)
  const items = [reading()]
  const queued = native.queued(items)
  items[0].samples.fill(0)
  items.length = 0
  assert.deepEqual(await queued, [reading()])
  await assert.rejects(native.queued([{ ...reading(), id: hi + 1n }]), { code: "ERR_OUT_OF_RANGE" })
  writeFileSync(
    join(dir, "app.mts"),
    `
import { readings, rows, queued, type Reading } from "./native/index.js"
import { instantiate } from "./web/index.js"
const api = await instantiate(new Uint8Array())
const items: Reading[] = await queued(api.readings(readings([])))
const matrix: BigInt64Array[] = rows(api.rows([new BigInt64Array()]))
const cube: Float32Array[][] | null = api.cube(null)
const values: unknown[] = api.values([Symbol(), null, () => 1])
// @ts-expect-error An opaque element needs narrowing.
api.values(["a"])[0].toUpperCase()
// @ts-expect-error Each row requires the declared numeric element type.
rows([new Int32Array()])
// @ts-expect-error The id is a u64.
api.readings([{ id: 1, label: "", samples: new Int16Array(), note: null }])
`,
  )
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      "--strict",
      "--noEmit",
      "--module",
      "nodenext",
      "--target",
      "es2022",
      "app.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})
