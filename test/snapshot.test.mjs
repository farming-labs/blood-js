import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { isMarkedAsUntransferable, Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { renderAddon } from "../dist/addon.js"
import { renderBridge } from "../dist/bridge.js"
import { nodeHeaders } from "../dist/compiler.js"
import { parseModule } from "../dist/signatures.js"

const example = join(import.meta.dirname, "../examples/snapshot.blood")
const source = readFileSync(example, "utf8")
const require = createRequire(import.meta.url)

test("external slices capture the selected range while the borrowed input is live", () => {
  const mod = parseModule(source)
  assert.match(generateTypes({ entry: example }), /copy a nonempty result before transferring/)
  assert.match(renderBridge(mod).bridge, /BloodJsOutput\.slice_u8/)
  assert.doesNotMatch(renderBridge(mod).bridge, /try_box|\.to_vec\(/)
  assert.doesNotMatch(renderBridge(mod, true).bridge, /BloodJsOutput\.slice_u8/)
  for (const names of [new Set(), new Set(["copy", "range"])]) {
    const addon = renderAddon(mod, names)
    assert.match(addon, /bj_finalize_slice/)
    assert.doesNotMatch(addon, /\.owner = bj_fn_|bj_vector_drop_u8/)
  }
  assert.throws(() => parseModule(source.replace("-> [u8]", "-> [u16]")), /matching input/)
})

test("only matching private slices can move into an external result", () => {
  const mod = parseModule(source)
  assert.doesNotMatch(renderAddon(mod, new Set()), /bj_capture_slice/)
  const worker = renderAddon(mod, new Set(["copy", "range"]))
  assert.match(worker, /bj_capture_slice\(env, /)
  assert.doesNotMatch(worker, /bj_read_array|free\(call->v\d+\.data\)/)
  const mixed = parseModule(`
namespace inputs
/// @js external
pub fn select(a: [u8], b: [f64], c: [u8], first: bool) -> [u8] {
    if first { a } else { c }
}
`)
  const choose = renderAddon(mixed, new Set(["select"]))
  assert.equal(choose.match(/bj_capture_slice\(/g)?.length, 2)
  assert.match(choose, /bj_read_array\(env, argv\[1\]/)
  assert.equal(choose.match(/bj_release_vector\(/g)?.length, 3)
})

const eager = join(import.meta.dirname, "../examples/eager.blood")

test("eager copies require an external slice and apply to both capture and publication", () => {
  const text = readFileSync(eager, "utf8")
  const mod = parseModule(text)
  for (const workers of [new Set(), new Set(["copy", "range"])]) {
    const addon = renderAddon(mod, workers)
    assert.equal(addon.match(/\.eager = true/g)?.length, 2)
    assert.doesNotMatch(renderAddon(parseModule(source), workers), /\.eager = true/)
  }
  assert.throws(() => parseModule(text.replace("external eager", "eager")), /external eager/)
  assert.throws(() => parseModule(text.replace("-> [u8]", "-> Vec<u8>")), /external eager/)
  assert.throws(() => parseModule(text.replace("external eager", "external eager eager")), /once/)
})

test("eager captures and results copy every byte once even above the page threshold", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-eager-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const binary = join(dir, "eager.node")
  const linking =
    process.platform === "darwin" ? ["-bundle", "-undefined", "dynamic_lookup"] : ["-shared"]
  execFileSync(process.env.CC ?? "cc", [
    "-std=c11",
    "-DNAPI_VERSION=8",
    "-fPIC",
    "-O2",
    "-pthread",
    "-I",
    nodeHeaders(),
    "-I",
    join(import.meta.dirname, "../native"),
    join(import.meta.dirname, "eager.c"),
    ...linking,
    "-o",
    binary,
  ])
  execFileSync(process.execPath, ["-e", "require(process.argv[1])", binary])
})

test("external slices are independent through source and result writes, detachment and GC", (t) =>
  checkSlices(t, source, "external"))

test("eager slices are independent through source and result writes, detachment and GC", (t) =>
  checkSlices(t, readFileSync(eager, "utf8"), "external eager"))

async function checkSlices(t, functions, policy) {
  const root = mkdtempSync(join(tmpdir(), "blood-js-snapshot-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entry = join(root, "snapshot.blood")
  writeFileSync(
    entry,
    functions +
      `
pub fn plain(data: [u8]) -> [u8] { data }
/// @js external
pub fn vector(data: [u8]) -> Vec<u8> { data.to_vec() }
/// @js ${policy}
pub fn tail(data: [f64], start: u64) -> [f64] { data[start..] }
/// @js ${policy}
pub fn later(data: [u8]) -> [u8] { data }
/// @js ${policy}
pub fn choose(a: [u8], b: [u8], first: bool) -> [u8] {
    if first { a } else { b }
}
/// @js ${policy}
pub fn crop(data: [u8], start: u64, end: u64) -> [u8] { data[start..end] }
/// @js ${policy}
pub fn floats(data: [f64]) -> [f64] { data }
/// @js ${policy}
pub fn checked(data: [u8], ok: bool) -> Result<[u8],str> {
    if ok { .Ok(data[1..]) } else { .Err("rejected") }
}
/// @js ${policy}
pub fn notify(data: [u8], run: () -> bool) -> [u8] { assert run(); data }
`,
  )
  const native = build({
    entry,
    release: true,
    async: ["later", "choose", "crop", "floats"],
    outDir: join(root, "addon"),
  })
  const api = require(native.binary)
  assert.equal(api.copy, require(native.cjs).copy)
  assert.equal(api.range, (await import(pathToFileURL(native.esm))).range)
  for (const size of [0, 3, 2097151, 2097152, 2097153, 8388607, 8388608, 8388621]) {
    const storage = new Uint8Array(size + 54).fill(231)
    const input = storage.subarray(11, 11 + size)
    for (let i = 0; i < input.length; i++) input[i] = i % 251
    const ref = Buffer.from(input)
    const first = api.copy(input)
    const second = api.range(storage, 11n, 11n + BigInt(size))
    const third = api.copy(second)
    const pending = api.later(input)
    for (const output of [first, second, third]) {
      assert.ok(Buffer.isBuffer(output))
      assert.equal(output.byteOffset, 0)
      assert.equal(output.buffer.byteLength, size)
      assert.deepEqual(output, ref)
      if (size) {
        assert.ok(isMarkedAsUntransferable(output.buffer))
        assert.throws(() => structuredClone(output.buffer, { transfer: [output.buffer] }), {
          name: "DataCloneError",
        })
      }
    }
    first.fill(253)
    assert.deepEqual(Buffer.from(input), ref)
    input.fill(252)
    assert.deepEqual(second, ref)
    second.fill(254)
    assert.deepEqual(third, ref)
    structuredClone(storage.buffer, { transfer: [storage.buffer] })
    assert.deepEqual(third, ref)
    const saved = await pending
    assert.deepEqual(saved, ref)
    if (size) assert.ok(isMarkedAsUntransferable(saved.buffer))
    saved.fill(0)
    assert.deepEqual(third, ref)
    assert.throws(() => api.copy(input), { code: "ERR_INVALID_ARG_TYPE" })
  }
  const left = Buffer.alloc(2097181, 20).subarray(1, -2)
  const right = Buffer.alloc(left.length, 22)
  const outputs = [
    api.choose(left, right, true),
    api.choose(left, right, false),
    api.crop(left, 17n, BigInt(left.length)),
    api.crop(right, 0n, 3n),
  ]
  left.fill(3)
  right.fill(4)
  const [a, b, part, prefix] = await Promise.all(outputs)
  assert.ok(a.equals(Buffer.alloc(left.length, 20)))
  a.fill(42)
  assert.ok(b.equals(Buffer.alloc(right.length, 22)))
  assert.ok(part.equals(Buffer.alloc(left.length - 17, 20)))
  assert.equal(part.buffer.byteLength, left.length - 17)
  assert.deepEqual(prefix, Buffer.alloc(3, 22))
  assert.equal(prefix.buffer.byteLength, 3)
  assert.equal(left[0], 3)
  await assert.rejects(api.choose(left, {}, false), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(api.crop(left, 0n, BigInt(left.length + 1)), { code: "ERR_BLOOD_TRAP" })
  assert.throws(
    () =>
      api.notify(left, () => {
        throw new Error("callback failed")
      }),
    /callback failed/,
  )
  const nums = new Float64Array(524301).fill(-0.5)
  const bits = new BigUint64Array(nums.buffer)
  bits[1] = 0x7ff8000000000001n
  const later = api.floats(nums)
  const tail = api.tail(nums, 1n)
  assert.ok(tail instanceof Float64Array)
  assert.equal(tail.byteOffset, 0)
  assert.equal(tail.buffer.byteLength, nums.byteLength - 8)
  assert.ok(isMarkedAsUntransferable(tail.buffer))
  assert.deepEqual(new BigUint64Array(tail.buffer), bits.slice(1))
  tail.fill(42)
  assert.equal(nums.at(-1), -0.5)
  const expectedBits = bits.slice()
  structuredClone(nums.buffer, { transfer: [nums.buffer] })
  const received = await later
  assert.ok(received instanceof Float64Array)
  assert.deepEqual(new BigUint64Array(received.buffer), expectedBits)
  const empty = Buffer.alloc(0)
  assert.throws(() => api.range(empty, 0n, 1n), { code: "ERR_BLOOD_TRAP" })
  assert.throws(() => api.copy(new Uint8Array(new SharedArrayBuffer(4))), {
    code: "ERR_INVALID_ARG_TYPE",
  })
  assert.deepEqual(api.vector(Buffer.of(42)), Buffer.of(42))
  assert.equal(isMarkedAsUntransferable(api.plain(Buffer.of(42)).buffer), false)
  assert.throws(() => api.checked(Buffer.of(1), false), { code: "ERR_BLOOD_RESULT" })
  assert.deepEqual(api.checked(Buffer.of(1, 42), true), Buffer.of(42))
  const detached = new Uint8Array(2097153).fill(91)
  const observed = api.notify(detached, () => {
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    return true
  })
  assert.deepEqual(observed, Buffer.alloc(2097153, 91))
  const cancel = new AbortController()
  const call = api.later(Buffer.alloc(4194304, 42), cancel.signal)
  cancel.abort()
  await assert.rejects(call, { code: "ERR_BLOOD_CANCELLED" })
  assert.deepEqual(await api.later(Buffer.of(7)), Buffer.of(7))
  const worker = new Worker(
    `
    const {parentPort, workerData}=require("node:worker_threads")
    const {copy,later}=require(workerData)
    globalThis.live=copy(Buffer.alloc(4194307,42))
    later(globalThis.live).then(result=>parentPort.postMessage(result.at(-1)))
  `,
    { eval: true, workerData: native.binary },
  )
  const values = []
  worker.on("message", (v) => values.push(v))
  await new Promise((resolve, reject) => {
    worker.on("error", reject)
    worker.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error("Worker exited with " + code)),
    )
  })
  assert.deepEqual(values, [42])
  execFileSync(process.execPath, [
    "--expose-gc",
    "-e",
    `
    const assert=require("node:assert/strict")
    const { copy }=require(process.argv[1])
    const retain=()=>copy(Buffer.alloc(4194307,77)).subarray(1,-2)
    const view=retain()
    global.gc()
    assert.deepEqual(view,Buffer.alloc(4194304,77))
    view.fill(11)
    global.gc()
    assert.equal(view.at(-1),11)
  `,
    native.binary,
  ])
}

test("external slices remain ordinary independent arrays in WebAssembly", (t) =>
  checkWeb(t, example))
test("eager slices remain ordinary independent arrays in WebAssembly", (t) => checkWeb(t, eager))

async function checkWeb(t, entry) {
  const dir = mkdtempSync(join(tmpdir(), "blood-snapshot-web-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const web = buildWasm({ entry, outDir: join(dir, "web") })
  const api = await (await import(pathToFileURL(web.esm))).instantiate(readFileSync(web.binary))
  const storage = Uint8Array.of(1, 20, 22, 4)
  const selected = api.range(storage, 1n, 3n)
  storage.fill(0)
  assert.deepEqual(selected, Uint8Array.of(20, 22))
  assert.equal(isMarkedAsUntransferable(selected.buffer), false)
}
