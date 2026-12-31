import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { renderAddon } from "../dist/addon.js"
import { renderBridge } from "../dist/bridge.js"
import { parseModule } from "../dist/signatures.js"

const require = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), "blood-views-"))
const entry = join(import.meta.dirname, "../examples/views.blood")
let native, web
after(() => rmSync(dir, { recursive: true, force: true }))
before(async () => {
  native = require(
    build({ entry, release: true, async: ["extract"], outDir: join(dir, "addon") }).binary,
  )
  const wasm = buildWasm({ entry, outDir: join(dir, "web") })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
})

test("byte containers initialize one private vector on plain and queued calls", () => {
  const mod = parseModule(readFileSync(entry, "utf8"))
  const plain = renderAddon(mod, new Set())
  assert.match(plain, /bj_borrow_buffer\(env, argv\[0\], "input", &v0, false\)/)
  assert.match(plain, /bj_borrow_buffer\(env, argv\[0\], "input", &v0, true\)/)
  assert.match(plain, /bj_borrow_array\(env, argv\[0\], "input", &v0, napi_uint8_clamped_array/)
  assert.doesNotMatch(plain, /bj_read_array|bj_read_buffer|free\(v0\.data\)/)
  const asyncNames = new Set(["extract", "buffer", "view", "pixels"])
  const queued = renderAddon(mod, asyncNames)
  assert.equal(queued.match(/&& bj_capture_u8\(env, view, &call->/g)?.length, 4)
  assert.doesNotMatch(
    queued,
    /bj_read_buffer|bj_read_array|bj_borrow_\w+\(env, argv\[0\], "input", &call->/,
  )
  const { bridge } = renderBridge(mod, false, undefined, asyncNames)
  assert.equal(bridge.match(/@export\("bj_snapshot_u8"\)/g)?.length, 1)
})

test("queued containers and later getters cannot change selected bytes", async (t) => {
  const work = mkdtempSync(join(tmpdir(), "blood-view-snapshots-"))
  t.after(() => rmSync(work, { force: true, recursive: true }))
  const file = join(work, "views.blood")
  writeFileSync(
    file,
    readFileSync(entry, "utf8") +
      `
pub struct Check { pub ok: bool }
pub fn checked(input: DataView, flag: Check) -> ArrayBuffer {
    assert flag.ok
    ArrayBuffer { bytes: input.bytes.clone() }
}
`,
  )
  const api = require(
    build({
      entry: file,
      outDir: join(work, "out"),
      release: true,
      async: ["buffer", "pixels", "view"],
    }).binary,
  )
  const source = Uint8Array.of(99, 20, 22, 77)
  const data = new DataView(source.buffer, 1, 2)
  const bytes = api.buffer(source.buffer)
  const view = api.view(data)
  const pixels = api.pixels(new Uint8ClampedArray(source.buffer, 1, 2))
  const checked = api.checked(data, {
    get ok() {
      structuredClone(source.buffer, { transfer: [source.buffer] })
      return true
    },
  })
  assert.equal(source.byteLength, 0)
  assert.deepEqual(new Uint8Array(checked), Uint8Array.of(20, 22))
  assert.deepEqual(new Uint8Array(await bytes), Uint8Array.of(99, 20, 22, 77))
  assert.deepEqual(new Uint8Array((await view).buffer), Uint8Array.of(20, 22))
  assert.deepEqual(await pixels, Uint8ClampedArray.of(20, 22))
  await assert.rejects(api.view(data), { code: "ERR_INVALID_ARG_TYPE" })
})

for (const runtime of ["native", "web"]) {
  test(runtime + " preserves the container type and copies only visible bytes", async () => {
    const api = runtime === "native" ? native : web
    for (const n of [0, 3, 1_048_579]) {
      const storage = new Uint8Array(n + 7)
      storage.fill(219)
      const data = storage.subarray(3, n + 3)
      data.fill(23)
      if (n) data[n - 1] = 255
      const snapshot = data.slice()
      const buffer = api.buffer(storage.buffer)
      assert.ok(buffer instanceof ArrayBuffer)
      assert.notEqual(buffer, storage.buffer)
      assert.deepEqual(new Uint8Array(buffer), storage)
      const input = new DataView(storage.buffer, 3, n)
      const pixels = new Uint8ClampedArray(storage.buffer, 3, n)
      for (const value of [input, pixels])
        for (const name of ["byteLength", "buffer", "byteOffset", "length"])
          Object.defineProperty(value, name, {
            get() {
              throw Error("unexpected getter")
            },
          })
      const output = api.view(input)
      const image = api.pixels(pixels)
      const copied = api.extract(input)
      storage.fill(0)
      assert.ok(output instanceof DataView)
      assert.ok(image instanceof Uint8ClampedArray)
      assert.equal(output.byteOffset, 0)
      assert.equal(image.byteOffset, 0)
      assert.deepEqual(new Uint8Array(output.buffer), snapshot)
      assert.deepEqual(new Uint8Array(image.buffer), snapshot)
      assert.deepEqual(new Uint8Array(await copied), snapshot)
    }
  })
  test(runtime + " rejects mismatched, shared and detached containers and remains usable", () => {
    const api = runtime === "native" ? native : web
    const detached = new ArrayBuffer(4)
    const view = new DataView(detached, 1, 2)
    const pixels = new Uint8ClampedArray(detached)
    structuredClone(detached, { transfer: [detached] })
    const shared = new SharedArrayBuffer(8)
    const forged = Object.create(DataView.prototype)
    for (const [fn, cases] of [
      [api.buffer, [new Uint8Array(), {}, shared, detached]],
      [api.view, [new ArrayBuffer(), new Uint8Array(), forged, new DataView(shared), view]],
      [api.pixels, [Buffer.alloc(4), new Uint8Array(), new Uint8ClampedArray(shared), pixels]],
    ])
      for (const value of cases) assert.throws(() => fn(value), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(api.view(new DataView(Uint8Array.of(42).buffer)).getUint8(0), 42)
  })
}

test("declarations preserve container types and require an explicit marker", () => {
  writeFileSync(
    join(dir, "app.mts"),
    `
import { buffer, view, pixels, extract } from "./addon/index.js"
import { instantiate } from "./web/index.js"
const input: ArrayBuffer = buffer(new ArrayBuffer(4))
const v: DataView = view(new DataView(input))
const copy: Promise<ArrayBuffer> = extract(v)
const image: Uint8ClampedArray = pixels(new Uint8ClampedArray(input))
const api = await instantiate(new Uint8Array())
const bytes: ArrayBuffer = api.extract(v)
// @ts-expect-error A typed array is not a DataView.
api.view(new Uint8Array())
// @ts-expect-error Blood's field is private to the adapter.
pixels({bytes: image})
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
  const bad = join(dir, "wrong.blood")
  writeFileSync(
    bad,
    "namespace invalid\n/// @js dataview\npub struct DataView { pub bytes: Vec<i8> }\npub fn read(value: DataView) {}",
  )
  assert.throws(() => generateTypes({ entry: bad }), /Vec<u8>/)
})

test("lists copy byte containers before the next getter runs", async (t) => {
  const work = mkdtempSync(join(tmpdir(), "blood-view-list-"))
  t.after(() => rmSync(work, { force: true, recursive: true }))
  const file = join(work, "views.blood")
  writeFileSync(
    file,
    readFileSync(entry, "utf8") +
      `
pub fn buffers(rows: Vec<ArrayBuffer>) -> Vec<ArrayBuffer> { rows.clone() }
pub fn views_of(rows: Vec<DataView>) -> Vec<DataView> { rows.clone() }
pub fn images(rows: Vec<Uint8ClampedArray>) -> Vec<Uint8ClampedArray> { rows.clone() }
`,
  )
  const { binary } = build({
    entry: file,
    release: true,
    async: ["images"],
    outDir: join(work, "native"),
  })
  const api = require(binary)
  for (const [name, make] of [
    ["buffers", (b) => b],
    ["views_of", (b) => new DataView(b, 1, b.byteLength - 2)],
    ["images", (b) => new Uint8ClampedArray(b, 1, b.byteLength - 2)],
  ]) {
    const first = Uint8Array.of(1, 20, 22, 2)
    const last = Uint8Array.of(3, 8, 9, 4)
    const rows = [make(first.buffer), null, make(last.buffer)]
    let reads = 0
    Object.defineProperty(rows, 1, {
      get() {
        reads++
        structuredClone(first.buffer, { transfer: [first.buffer] })
        return make(new ArrayBuffer(name === "buffers" ? 0 : 2))
      },
    })
    const pending = api[name](rows)
    last.fill(0)
    const result = await pending
    assert.equal(reads, 1)
    assert.equal(result[1].byteLength, 0)
    const bytes = result.map((row) => Array.from(new Uint8Array(row.buffer ?? row)))
    assert.deepEqual(
      bytes,
      name === "buffers" ? [[1, 20, 22, 2], [], [3, 8, 9, 4]] : [[20, 22], [], [8, 9]],
    )
    await assert.rejects(async () => api[name]([make(new SharedArrayBuffer(4))]), {
      code: "ERR_INVALID_ARG_TYPE",
    })
    assert.deepEqual(await api[name]([]), [])
  }
})
