import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { isMarkedAsUntransferable, Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { renderBridge } from "../dist/bridge.js"
import { renderAddon } from "../dist/addon.js"
import { parseModule } from "../dist/signatures.js"

const example = fileURLToPath(new URL("../examples/move.blood", import.meta.url))
const source = readFileSync(example, "utf8")

test("move consumes a numeric vector and preserves the JS argument type", () => {
  assert.match(
    generateTypes({ entry: example }),
    /withFirst\(bytes: globalThis.Uint8Array, first: number\): globalThis.Uint8Array/,
  )
  const mod = parseModule(source)
  assert.match(renderAddon(mod, new Set()), /bj_borrow_array\(env, argv\[0\]/)
  const workers = new Set(["withFirst"])
  const addon = renderAddon(mod, workers)
  assert.match(
    addon,
    /bj_borrow_array\(env, argv\[0\], "bytes", &view, .* && bj_capture_u8\(env, view, &call->v0,/,
  )
  assert.doesNotMatch(addon, /bj_read_array|bj_capture_f64/)
  assert.match(addon, /bj_vector_drop_u8\(call->v\d+\)/)
  const { bridge } = renderBridge(mod, false, undefined, workers)
  assert.match(bridge, /@export\("bj_snapshot_u8"\)/)
  assert.match(bridge, /std.hot.try_box_into_inner<Vec<u8>>/)
  assert.doesNotMatch(renderBridge(mod, true).bridge, /bj_snapshot|try_box_into_inner/)
  assert.equal(bridge.match(/@export\("bj_vector_drop_u8"\)/g)?.length, 1)
  for (const type of ["[u8]", "str", "Option<Vec<u8>>", "Vec<Vec<u8>>", "Vec<str>", "u8"]) {
    assert.throws(
      () => parseModule(source.replace("bytes: Vec<u8>", "bytes: " + type)),
      /move.*Vec/,
    )
  }
  assert.throws(() => parseModule(source.replace("move bytes", "move mut bytes")), /move/)
})

test("moving a fresh vector leaves even overlapping JS inputs intact", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-move-"))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const entry = join(root, "transform.blood")
  writeFileSync(
    entry,
    source +
      `
pub fn offset(move data: Vec<i32>, move other: Vec<i32>) -> Vec<i32> {
    data[0] = 0i32
    data[1] = other[0]
    data
}
pub fn queued(move bytes: Vec<u8>) -> Vec<u8> { bytes }
pub struct Choice { pub yes: bool }
pub fn after_read(move bytes: Vec<u8>, choice: Choice) -> Vec<u8> {
    assert choice.yes
    bytes
}
pub fn after_call(move bytes: Vec<u8>, signal: () -> bool) -> Vec<u8> {
    assert signal()
    bytes
}
/// @js types=u16 name=words
pub fn identity<T>(move values: Vec<T>) -> Vec<T> { values }
`,
  )
  const addon = build({ entry, release: true, async: ["queued"], outDir: join(root, "native") })
  const api = createRequire(import.meta.url)(addon.binary)
  const wasm = buildWasm({ entry, outDir: join(root, "web") })
  const web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  for (const mod of [api, web]) {
    const { withFirst, scale, offset } = mod
    const samples = Float64Array.of(1, -0.5, 21, 1).subarray(1, 3)
    const scaled = scale(samples, 2)
    assert.deepEqual(scaled, Float64Array.of(-1, 42))
    assert.deepEqual(samples, Float64Array.of(-0.5, 21))
    if (mod === api) assert.ok(isMarkedAsUntransferable(scaled.buffer))
    const bytes = Buffer.of(11, 20, 22, 33).subarray(1, 3)
    const changed = withFirst(bytes, 42)
    assert.deepEqual([...changed], [42, 22])
    assert.deepEqual([...bytes], [20, 22])
    assert.equal(withFirst(Buffer.alloc(0), 2).length, 0)
    const a = Int32Array.of(3, -20, 22, 7).subarray(1, 3)
    assert.deepEqual(offset(a, a), Int32Array.of(0, -20))
    assert.deepEqual(a, Int32Array.of(-20, 22))
    assert.throws(() => withFirst(a, 42), { code: "ERR_INVALID_ARG_TYPE" })
  }
  const words = Uint16Array.of(65535, 42)
  for (const mod of [api, web]) {
    const result = mod.words(words)
    assert.deepEqual(result, words)
    assert.notEqual(result.buffer, words.buffer)
  }
  for (const method of ["after_call", "after_read"]) {
    const selected = Uint8Array.of(3, 20, 22, 4).subarray(1, 3)
    function detach() {
      structuredClone(selected.buffer, { transfer: [selected.buffer] })
      return true
    }
    const flag =
      method === "after_call"
        ? detach
        : {
            get yes() {
              return detach()
            },
          }
    assert.deepEqual(api[method](selected, flag), Buffer.of(20, 22))
    assert.equal(selected.byteLength, 0)
    assert.throws(() => api.withFirst(selected, 3), { code: "ERR_INVALID_ARG_TYPE" })
  }
  assert.throws(() => api.withFirst(new Uint8Array(new SharedArrayBuffer(2)), 1), {
    code: "ERR_INVALID_ARG_TYPE",
  })
  const input = Buffer.alloc(1048576, 17)
  assert.ok(isMarkedAsUntransferable(api.withFirst(input, 42).buffer))
  const pending = api.queued(input)
  input.fill(0)
  const output = await pending
  assert.deepEqual(output, Buffer.alloc(1048576, 17))
  assert.ok(!isMarkedAsUntransferable(output.buffer))
})

test("worker vectors preserve the snapshot through mutation, cancellation and shutdown", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-snapshot-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entry = join(root, "snapshots.blood")
  writeFileSync(
    entry,
    `namespace snapshots
/// @js async external
pub fn copy(move bytes: Vec<u8>) -> Vec<u8> { bytes }
/// @js async
pub fn maybe(bytes: Option<Vec<u8>>) -> Option<Vec<u8>> { bytes.clone() }
/// @js async external
pub fn select(move a: Vec<i32>, b: Vec<i32>) -> Vec<i32> {
    a[0] = b[1]
    a
}
pub struct Choice { pub yes: bool }
/// @js async
pub fn validate(bytes: Vec<u8>, choice: Choice) -> u8 {
    assert choice.yes
    bytes[0]
}
`,
  )
  const { binary } = build({ entry, release: true, outDir: join(root, "native") })
  const api = createRequire(import.meta.url)(binary)
  const view = Uint8Array.of(0, 20, 22, 0).subarray(1, 3)
  const moved = api.copy(view)
  const optional = api.maybe(view)
  const checked = api.validate(view, {
    get yes() {
      structuredClone(view.buffer, { transfer: [view.buffer] })
      return true
    },
  })
  assert.equal(view.byteLength, 0)
  assert.equal(await checked, 20)
  const bytes = await moved
  assert.deepEqual(bytes, Buffer.of(20, 22))
  assert.ok(isMarkedAsUntransferable(bytes.buffer))
  bytes.fill(0)
  assert.deepEqual(await optional, Buffer.of(20, 22))
  assert.equal(await api.maybe(null), null)
  assert.deepEqual(await api.maybe(Buffer.alloc(0)), Buffer.alloc(0))
  assert.deepEqual(await api.copy(Buffer.alloc(0)), Buffer.alloc(0))
  await assert.rejects(api.copy(view), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(api.copy(new Uint8Array(new SharedArrayBuffer(4))), {
    code: "ERR_INVALID_ARG_TYPE",
  })
  const ints = Int32Array.of(3, -20, 22, 7).subarray(1, 3)
  const selected = api.select(ints, ints)
  ints.fill(0)
  assert.deepEqual(await selected, Int32Array.of(22, 22))
  await assert.rejects(api.select(ints, view), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(api.select(ints, Int32Array.of(4)), { code: "ERR_BLOOD_TRAP" })
  const input = Buffer.alloc(1024 * 1024 + 13, 42)
  await assert.rejects(api.copy(input, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  const controller = new AbortController()
  const job = api.copy(input, controller.signal)
  controller.abort()
  await assert.rejects(job, { code: "ERR_BLOOD_CANCELLED" })
  const worker = new Worker(
    `
    const {parentPort, workerData}=require("node:worker_threads")
    const {copy}=require(workerData)
    const bytes=Buffer.alloc(1024*1024,42)
    globalThis.pending=Array.from({length:8},()=>copy(bytes))
    parentPort.postMessage("queued")
  `,
    { eval: true, workerData: binary },
  )
  try {
    await new Promise((resolve, reject) => {
      worker.once("message", resolve)
      worker.once("error", reject)
      worker.once("exit", (code) =>
        reject(new Error("Worker exited before queuing calls, code " + code)),
      )
    })
  } finally {
    await worker.terminate()
  }
  assert.deepEqual(await api.copy(input), input)
})
