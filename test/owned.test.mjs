import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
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

const require = createRequire(import.meta.url)
const example = fileURLToPath(new URL("../examples/owned.blood", import.meta.url))
const source = readFileSync(example, "utf8")

test("external results require a numeric vector or slice and preserve the public signature", () => {
  assert.match(
    generateTypes({ entry: example }),
    /copy\(bytes: globalThis.Uint8Array\): globalThis.Uint8Array/,
  )
  for (const type of ["Vec<str>", "Vec<bool>", "Vec<Vec<i32>>", "str", "Option<Vec<u8>>", "()"]) {
    assert.throws(
      () => parseModule(source.replace("-> Vec<u8>", "-> " + type)),
      /external.*Vec<u8>/,
    )
  }
  assert.doesNotThrow(() => parseModule(source.replaceAll("u8", "i32")))
  assert.doesNotThrow(() =>
    parseModule(source.replace("-> Vec<u8>", "-> [u8]").replace("bytes.to_vec()", "bytes")),
  )
  assert.throws(() => parseModule(source.replace("@js external", "@js external external")), /once/)
})

test("the native bridge returns the owner without reclaiming the handle", () => {
  for (const element of ["u8", "f64"]) {
    const mod = parseModule(source.replaceAll("u8", element))
    const { bridge } = renderBridge(mod)
    assert.match(bridge, /fn blood_js_call_0\(.*\) -> u64/)
    assert.match(
      bridge,
      /BloodJsOutput\.view_\w+\(context, mut data\)\s+match std\.hot\.try_box_new_shared/,
    )
    assert.doesNotMatch(bridge, /try_with_box_mut/)
    for (const workers of [new Set(), new Set(["copy"])])
      assert.match(renderAddon(mod, workers), /\.owner = bj_fn_0\(/)
    assert.doesNotMatch(
      renderBridge(mod, true).bridge,
      /try_box|blood_js_publish|BloodJsOutput\.view_/,
    )
  }
})

test("external results own live writable bytes and retain subviews across collection", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-owned-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entry = join(root, "owned.blood")
  writeFileSync(
    entry,
    source +
      `
pub fn plain(bytes:[u8]) -> Vec<u8> { bytes.to_vec() }
/// @js external
pub fn queued(move bytes: Vec<u8>) -> Vec<u8> { bytes }
/// @js external
pub fn literal() -> Vec<u8> {
    let out = std.Vec.new<u8>()
    out.push(42u8)
    out
}
/// @js external name=checked
pub fn checked_copy(bytes:[u8], ok:bool) -> Result<Vec<u8>, str> {
    if ok { .Ok(bytes.to_vec()) } else { .Err("rejected") }
}
/// @js external
pub fn change(bytes:[u8]) -> Vec<u8> {
    let out = bytes.to_vec()
    out[0] = 42u8
    out
}
`,
  )
  const result = build({ entry, release: true, async: ["queued"], outDir: join(root, "native") })
  const direct = require(result.binary)
  const esm = await import(pathToFileURL(result.esm))
  assert.equal(require(result.cjs).copy, direct.copy)
  assert.equal(esm.copy, direct.copy)
  const input = Buffer.alloc(8388625, 17).subarray(3, -1)
  const output = direct.copy(input)
  const literal = direct.literal()
  literal[0] = 3
  assert.deepEqual(direct.literal(), Buffer.of(42))
  assert.equal(literal[0], 3)
  const second = direct.checked(input, true)
  assert.ok(Buffer.isBuffer(output))
  assert.equal(output.byteOffset, 0)
  assert.equal(output.buffer.byteLength, input.length)
  assert.deepEqual(output, input)
  assert.notEqual(output.buffer, second.buffer)
  assert.equal(isMarkedAsUntransferable(output.buffer), true)
  assert.throws(() => structuredClone(output.buffer, { transfer: [output.buffer] }), {
    name: "DataCloneError",
  })
  const plain = direct.plain(input)
  assert.equal(structuredClone(plain.buffer, { transfer: [plain.buffer] }).byteLength, input.length)
  assert.equal(plain.byteLength, 0)
  input.fill(1)
  second.fill(2)
  assert.deepEqual(output, Buffer.alloc(output.length, 17))
  assert.throws(() => direct.checked(input, false), { code: "ERR_BLOOD_RESULT" })
  assert.throws(() => direct.change(Buffer.alloc(0)), { code: "ERR_BLOOD_TRAP" })
  assert.deepEqual(direct.change(Buffer.of(1, 2)), Buffer.of(42, 2))
  assert.deepEqual(direct.copy(Buffer.alloc(0)), Buffer.alloc(0))
  const wasm = buildWasm({ entry, outDir: join(root, "web") })
  const web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  const small = Uint8Array.of(1, 2, 3)
  const returned = web.copy(small)
  small.fill(0)
  assert.deepEqual(returned, Uint8Array.of(1, 2, 3))
  execFileSync(process.execPath, [
    "--expose-gc",
    "--input-type=module",
    "-e",
    `
    import {createRequire} from "node:module"
    const require=createRequire(import.meta.url)
    const assert=require("node:assert/strict")
    const {copy,queued}=require(process.argv[1])
    const {isMarkedAsUntransferable}=require("node:worker_threads")
    const bytes=Buffer.alloc(4)
    const live=Array.from({length:65537},(_,i)=>{
      bytes.writeUInt32LE(i)
      return copy(bytes)
    })
    assert.ok(isMarkedAsUntransferable(live.at(-1).buffer))
    global.gc()
    for (const [i,buf] of live.entries()) assert.equal(buf.readUInt32LE(),i)
    const input=Buffer.of(1,20,22,3).subarray(1,3)
    const pending=queued(input)
    input.fill(0)
    const result=await pending
    assert.deepEqual(result,Buffer.of(20,22))
    assert.ok(isMarkedAsUntransferable(result.buffer))
    live.length=0
    const view=copy(Buffer.alloc(1048576,93)).subarray(4,-4)
    for(let i=0;i<30;i++) {
      const other=copy(Buffer.alloc(1048576,i))
      other.fill(i)
      global.gc()
    }
    assert.deepEqual(view,Buffer.alloc(1048568,93))
    view.fill(44)
    assert.equal(view.at(-1),44)
  `,
    result.binary,
  ])
})

test("worker results survive collection, cancellation and environment shutdown", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-owner-worker-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { binary } = build({
    entry: example,
    release: true,
    async: ["copy"],
    outDir: join(root, "async"),
  })
  const { copy } = require(binary)
  const input = Buffer.alloc(1024 * 1024, 65)
  const pending = copy(input)
  input.fill(0)
  const out = await pending
  assert.deepEqual(out, Buffer.alloc(input.length, 65))
  assert.equal(isMarkedAsUntransferable(out.buffer), true)
  const controller = new AbortController()
  const active = copy(input, controller.signal)
  controller.abort()
  await assert.rejects(active, { code: "ERR_BLOOD_CANCELLED" })
  await assert.rejects(copy(input, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  const worker = new Worker(
    `
    const {parentPort,workerData}=require("node:worker_threads")
    const {copy}=require(workerData)
    copy(Buffer.alloc(1024*1024,42)).then(bytes=>{
      globalThis.live=bytes
      parentPort.postMessage(bytes[0])
    })
  `,
    { eval: true, workerData: binary },
  )
  const values = []
  worker.on("message", (value) => values.push(value))
  await new Promise((resolve, reject) => {
    worker.once("error", reject)
    worker.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error("Worker exited with " + code)),
    )
  })
  assert.deepEqual(values, [42])
  assert.deepEqual(await copy(Buffer.of(42)), Buffer.of(42))
  execFileSync(
    process.execPath,
    [
      "--import",
      "@farming-labs/blood-js/register",
      "--input-type=module",
      "-e",
      `
    import {copy} from "./examples/owned.blood"
    import {isMarkedAsUntransferable} from "node:worker_threads"
    import assert from "node:assert/strict"
    assert.equal(isMarkedAsUntransferable(copy(Buffer.of(1)).buffer),true)
  `,
    ],
    { cwd: fileURLToPath(new URL("..", import.meta.url)) },
  )
})

test("external numeric vectors keep element widths, bit patterns and typed owners", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-numeric-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entry = join(root, "numeric.blood")
  const types = {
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
  writeFileSync(
    entry,
    `namespace numeric
${Object.keys(types)
  .map((type) => "/// @js external types=" + type + " name=copy_" + type)
  .join("\n")}
pub fn copy<T>(move data: Vec<T>) -> Vec<T> { data }
/// @js external
pub fn checked(values: [i32], ok: bool) -> Result<Vec<i32>, str> {
    if ok { .Ok(values.to_vec()) } else { .Err("rejected") }
}
`,
  )
  const { binary } = build({
    entry,
    release: true,
    async: ["checked"],
    outDir: join(root, "native"),
  })
  const native = require(binary)
  const wasm = buildWasm({ entry, outDir: join(root, "web") })
  const web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  const declarations = generateTypes({ entry })
  for (const [type, ArrayType] of Object.entries(types)) {
    const name = "copy_" + type
    const js = "globalThis." + ArrayType.name
    assert.ok(declarations.includes(name + "(data: " + js + "): " + js))
    for (const api of [native, web]) {
      const input = new ArrayType(259).subarray(1, -1)
      const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 97 + 11) & 255
      const expected = bytes.slice()
      const output = api[name](input)
      assert.equal(output.constructor, type === "u8" && api === native ? Buffer : ArrayType)
      assert.equal(output.length, input.length)
      assert.equal(output.byteOffset, 0)
      assert.equal(output.buffer.byteLength, input.byteLength)
      assert.notEqual(output.buffer, input.buffer)
      bytes.fill(0)
      assert.deepEqual(new Uint8Array(output.buffer), expected)
      if (api === native) {
        assert.ok(isMarkedAsUntransferable(output.buffer))
        assert.throws(() => structuredClone(output.buffer, { transfer: [output.buffer] }), {
          name: "DataCloneError",
        })
      }
      const empty = api[name](new ArrayType())
      assert.equal(empty.constructor, output.constructor)
      assert.equal(empty.length, 0)
    }
  }
  const values = Int32Array.of(-2147483648, 42, 2147483647)
  assert.deepEqual(web.checked(values, true), values)
  assert.throws(() => web.checked(values, false), { code: "ERR_BLOOD_RESULT" })
  const pending = native.checked(values, true)
  values.fill(0)
  const result = await pending
  assert.deepEqual(result, Int32Array.of(-2147483648, 42, 2147483647))
  assert.ok(isMarkedAsUntransferable(result.buffer))
  await assert.rejects(native.checked(values, false), { code: "ERR_BLOOD_RESULT" })
  const cancel = new AbortController()
  const job = native.checked(values, true, cancel.signal)
  cancel.abort()
  await assert.rejects(job, { code: "ERR_BLOOD_CANCELLED" })
  execFileSync(process.execPath, [
    "--expose-gc",
    "-e",
    `
    const assert = require("node:assert/strict")
    const { copy_i64, copy_f64 } = require(process.argv[1])
    const {isMarkedAsUntransferable} = require("node:worker_threads")
    const view = copy_i64(BigInt64Array.of(0n, -7n, 1n << 60n, 0n)).subarray(1, -1)
    const live = Array.from({length: 65537}, (_, i) => copy_f64(Float64Array.of(i, -i)))
    global.gc()
    assert.deepEqual(view, BigInt64Array.of(-7n, 1n << 60n))
    view[0] = 42n
    assert.equal(view[0], 42n)
    assert.ok(isMarkedAsUntransferable(live.at(-1).buffer))
    for (const [i, pair] of live.entries()) {
      assert.equal(pair[0], i)
      assert.equal(pair[1], -i)
    }
  `,
    binary,
  ])
  const worker = new Worker(
    `
    const { parentPort, workerData } = require("node:worker_threads")
    const api = require(workerData)
    globalThis.view = api.copy_f64(Float64Array.of(7, 42)).subarray(1)
    parentPort.postMessage(view[0])
  `,
    { eval: true, workerData: binary },
  )
  const replies = []
  worker.on("message", (value) => replies.push(value))
  await new Promise((resolve, reject) => {
    worker.once("error", reject)
    worker.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error("Worker exited with " + code)),
    )
  })
  assert.deepEqual(replies, [42])
})
