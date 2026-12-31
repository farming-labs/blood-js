import assert from "node:assert/strict"
import { createHook } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { getEventListeners, once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"

import { build } from "@farming-labs/blood-js"

let dir, binary, addon

before(() => {
  dir = mkdtempSync(join(tmpdir(), "blood-js-native-"))
  const result = build({
    entry: fileURLToPath(new URL("./fixtures/native.blood", import.meta.url)),
    outDir: dir,
    release: true,
    async: ["queued_copy", "queued_text", "queued_unit"],
  })
  binary = result.binary
  addon = createRequire(import.meta.url)(binary)
})

after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test("a fresh Node process can require the raw addon and recover from a trap", () => {
  assert.match(binary, /\.node$/)
  execFileSync(process.execPath, [
    "-e",
    `
      const assert = require("node:assert/strict")
      const { add, check } = require(process.argv[1])
      assert.equal(add(20, 22), 42)
      assert.throws(() => add(1), { code: "ERR_INVALID_ARG_COUNT" })
      assert.throws(() => add(1, 2, 3), { code: "ERR_INVALID_ARG_COUNT" })
      assert.throws(() => add(1, "2"), { code: "ERR_INVALID_ARG_TYPE", message: /\`b\`/ })
      assert.throws(() => check(false), { code: "ERR_BLOOD_TRAP", message: /assertion_failed/ })
      assert.equal(check(true), undefined)
      assert.equal(add(40, 2), 42)
    `,
    binary,
  ])
})

test("integer arguments preserve signed and unsigned limits without coercion", () => {
  const range = { name: "RangeError", code: "ERR_OUT_OF_RANGE" }
  const wrongType = { name: "TypeError", code: "ERR_INVALID_ARG_TYPE" }
  for (const [fn, min, max, step] of [
    [(x) => addon.add(x, 0), -(2 ** 31), 2 ** 31 - 1, 1],
    [addon.unsigned, 0, 2 ** 32 - 1, 1],
    [addon.signed64, -(2n ** 63n), 2n ** 63n - 1n, 1n],
    [addon.unsigned64, 0n, 2n ** 64n - 1n, 1n],
  ]) {
    assert.equal(fn(min), min)
    assert.equal(fn(max), max)
    assert.throws(() => fn(min - step), range)
    assert.throws(() => fn(max + step), range)
    assert.throws(() => fn(typeof step === "bigint" ? 1 : 1n), wrongType)
  }
  assert.throws(() => addon.add(0.5, 0), range)
  assert.throws(() => addon.unsigned(1.5), range)
})

test("boolean and floating point arguments have distinct native representations", () => {
  assert.equal(addon.invert(false), true)
  assert.equal(addon.invert(true), false)
  assert.throws(() => addon.invert(0), { code: "ERR_INVALID_ARG_TYPE" })
  assert.equal(addon.single(1 / 3), Math.fround(1 / 3))
  assert.equal(addon.double(Number.MAX_VALUE), Number.MAX_VALUE)
  assert.throws(() => addon.single(Number.MAX_VALUE), { code: "ERR_OUT_OF_RANGE" })
  for (const x of [NaN, Infinity, -Infinity]) {
    assert.throws(() => addon.double(x), { code: "ERR_OUT_OF_RANGE" })
  }
})

test("strings and bytes round-trip empty values, Unicode, NULs and offset views", () => {
  for (const text of ["", "a\0b", "ሰላም 𝄞", "海".repeat(4096)]) {
    assert.equal(addon.echo(text), text)
  }
  assert.throws(() => addon.echo(Buffer.alloc(0)), { code: "ERR_INVALID_ARG_TYPE" })
  const bytes = Buffer.from([10, 255, 0, 11])
  const result = addon.copy(bytes.subarray(1, 3))
  bytes.fill(0)
  assert.ok(result instanceof Uint8Array)
  assert.deepEqual([...result], [255, 0])
  assert.deepEqual([...addon.copy(new Uint8Array())], [])
})

test("invalid byte views are rejected before calling Blood", () => {
  const detached = new Uint8Array([1, 2])
  structuredClone(detached, { transfer: [detached.buffer] })
  for (const value of [
    detached,
    new Uint8Array(new SharedArrayBuffer(1)),
    new Uint8ClampedArray([1]),
    new Int8Array([1]),
    new Uint16Array([1]),
    new DataView(new ArrayBuffer(1)),
    [1],
    "bytes",
  ]) {
    assert.throws(() => addon.copy(value), { code: "ERR_INVALID_ARG_TYPE" })
  }
})

test("async calls schedule native work, own input bytes and return promises", async () => {
  const types = []
  const hook = createHook({ init: (_, type) => types.push(type) }).enable()
  const source = new Uint8Array([99, 17, 0, 255, 99])
  let pending
  try {
    pending = addon.queued_copy(source.subarray(1, 4), true)
    source.fill(0)
    structuredClone(source, { transfer: [source.buffer] })
  } finally {
    hook.disable()
  }
  assert.ok(types.includes("blood:queued_copy"))
  assert.ok(pending instanceof Promise)
  assert.deepEqual([...(await pending)], [17, 0, 255])
  assert.equal(await addon.queued_unit(), undefined)
})

test("async argument errors and traps reject one call without poisoning the queue", async () => {
  await assert.rejects(addon.queued_unit(1), { code: "ERR_INVALID_ARG_COUNT" })
  await assert.rejects(addon.queued_copy(Buffer.alloc(1), 1), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(addon.queued_text("test", -1n), { code: "ERR_OUT_OF_RANGE" })
  await Promise.all(
    Array.from({ length: 64 }, async (_, i) => {
      const bytes = Buffer.from([i])
      const result = addon.queued_copy(bytes, i % 2 === 0)
      if (i % 2 === 0) assert.deepEqual([...(await result)], [i])
      else await assert.rejects(result, { code: "ERR_BLOOD_TRAP", message: /assertion_failed/ })
      assert.equal(await addon.queued_text("海\0", BigInt(i)), i + " 海\0")
    }),
  )
  assert.equal(addon.add(40, 2), 42)
})

test("workers share one binary, drain their own queue and exit cleanly", async () => {
  async function callInWorker(id) {
    const worker = new Worker(
      `
        const { parentPort, workerData } = require("node:worker_threads")
        const addon = require(workerData.binary)
        addon.queued_text("worker", workerData.id).then(value => parentPort.postMessage(value))
      `,
      { eval: true, workerData: { binary, id } },
    )
    const messages = []
    worker.on("message", (value) => messages.push(value))
    assert.deepEqual(await once(worker, "exit"), [0])
    assert.deepEqual(messages, [id + " worker"])
  }
  await Promise.all([callInWorker(1n), callInWorker(2n)])
  assert.equal(await addon.queued_text("parent", 3n), "3 parent")
})

test("terminating a worker with queued completions leaves the main addon usable", async () => {
  const worker = new Worker(
    `
      const { parentPort, workerData } = require("node:worker_threads")
      const addon = require(workerData)
      const data = new Uint8Array(16384)
      for (let i = 0; i < 32; i++) addon.queued_copy(data, true, new AbortController().signal)
      parentPort.postMessage("queued")
      // Keep JS completions pending until the parent terminates this worker.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
    `,
    { eval: true, workerData: binary },
  )
  const [message] = await once(worker, "message")
  assert.equal(await worker.terminate(), 1)
  assert.equal(message, "queued")
  assert.equal(await addon.queued_text("parent", 4n), "4 parent")
})

const cancelled = { name: "AbortError", code: "ERR_BLOOD_CANCELLED" }
test("an already aborted call never queues an async resource", async () => {
  const types = []
  const controller = new AbortController()
  controller.abort()
  const hook = createHook({ init: (_, type) => types.push(type) }).enable()
  try {
    await assert.rejects(addon.queued_unit(controller.signal), cancelled)
  } finally {
    hook.disable()
  }
  assert.equal(types.includes("blood:queued_unit"), false)
  assert.equal(getEventListeners(controller.signal, "abort").length, 0)
  assert.equal(await addon.queued_unit(undefined), undefined)
  await assert.rejects(addon.queued_unit({ aborted: false }), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(addon.queued_unit(controller.signal, undefined), {
    code: "ERR_INVALID_ARG_COUNT",
  })
})

test("aborting pending work rejects once and releases every listener", async () => {
  const controller = new AbortController()
  const { signal } = controller
  signal.addEventListener("abort", (e) => e.stopImmediatePropagation(), { once: true })
  const copy = addon.queued_copy(Uint8Array.of(1, 2), true, signal)
  const error = addon.queued_copy(Uint8Array.of(1), false, signal)
  const text = addon.queued_text("discard", 42n, signal)
  const ok = addon.queued_text("remain", 42n)
  const results = Promise.allSettled([copy, error, text])
  assert.equal(getEventListeners(signal, "abort").length, 4)
  controller.abort()
  controller.abort()
  for (const outcome of await results) {
    assert.equal(outcome.status, "rejected")
    assert.equal(outcome.reason.name, cancelled.name)
    assert.equal(outcome.reason.code, cancelled.code)
  }
  assert.equal(await ok, "42 remain")
  assert.equal(getEventListeners(signal, "abort").length, 0)
})

test("native abort listeners become inert after success, trap or input failure", async () => {
  const controller = new AbortController()
  const { signal } = controller
  const p = addon.queued_text("ok", 7n, signal)
  const [listener] = getEventListeners(signal, "abort")
  assert.equal(typeof listener, "function")
  assert.equal(await p, "7 ok")
  assert.equal(getEventListeners(signal, "abort").length, 0)
  listener()
  await assert.rejects(addon.queued_copy(new Uint8Array(), false, signal), {
    code: "ERR_BLOOD_TRAP",
  })
  await assert.rejects(addon.queued_text("", -1n, signal), { code: "ERR_OUT_OF_RANGE" })
  assert.equal(getEventListeners(signal, "abort").length, 0)
  controller.abort()
  assert.equal(await addon.queued_unit(), undefined)
})
