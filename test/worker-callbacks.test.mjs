import assert from "node:assert/strict"
import { once, getEventListeners } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, before, after } from "node:test"
import { threadId, Worker } from "node:worker_threads"
import { build } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-workers-"))
let addon, binary
before(() => {
  const entry = join(dir, "callbacks.blood")
  writeFileSync(
    entry,
    readFileSync(new URL("../examples/callbacks.blood", import.meta.url), "utf8") +
      `
pub fn sequence(x:i32, next:i32 -> i32, notify:i32 -> ()) -> i32 {
    let value = next(x)
    notify(value)
    next(value)
}
pub fn local(x: i32, f:i32 -> i32) -> i32 { f(x) }
`,
  )
  binary = build({
    entry,
    outDir: join(dir, "native"),
    async: ["twice", "visit", "combine", "ready", "sequence", "decorate", "transform_bytes"],
    release: true,
  }).binary
  addon = createRequire(import.meta.url)(binary)
})
after(() => rmSync(dir, { recursive: true, force: true }))

test("native workers wait for typed replies on the calling JS thread", async () => {
  const caller = threadId
  const trace = []
  const pending = addon.sequence(
    40,
    (x) => {
      assert.equal(threadId, caller)
      trace.push("next " + x)
      return addon.local(x, (n) => n + 1)
    },
    (x) => trace.push("notify " + x),
  )
  assert.ok(pending instanceof Promise)
  assert.deepEqual(trace, [])
  assert.equal(await pending, 42)
  assert.deepEqual(trace, ["next 40", "notify 41", "next 41"])
  assert.equal(await addon.combine(2n ** 64n - 1n, 1n, (a, b) => a - b), 2n ** 64n - 2n)
  assert.equal(await addon.ready(() => true), true)
  const items = []
  const input = Int16Array.from({ length: 512 }, (_, i) => i - 256)
  const expected = Array.from(input)
  const visit = addon.visit(input, (x) => items.push(x))
  input.fill(0)
  assert.equal(await visit, undefined)
  assert.deepEqual(items, expected)
})

test("callback failures reject exactly one invocation and preserve thrown values", async () => {
  for (const error of [new Error("stop"), 17, "oops", null, undefined]) {
    let calls = 0
    await assert.rejects(
      addon.twice(1, () => {
        calls++
        throw error
      }),
      (e) => Object.is(e, error),
    )
    assert.equal(calls, 1)
  }
  await assert.rejects(
    addon.twice(1, () => 0.5),
    { code: "ERR_OUT_OF_RANGE" },
  )
  await assert.rejects(
    addon.ready(() => Promise.resolve(true)),
    { code: "ERR_INVALID_ARG_TYPE" },
  )
  await assert.rejects(
    addon.sequence(40, (x) => x, false),
    { code: "ERR_INVALID_ARG_TYPE" },
  )
  await Promise.all(
    Array.from({ length: 32 }, async (_, i) => {
      assert.equal(await addon.twice(i, (n) => n + 1), i + 2)
    }),
  )
})

test("aborting before and inside callbacks suppresses later JS calls", async () => {
  for (const when of ["before", "during"]) {
    const ctl = new AbortController()
    let calls = 0
    const pending = addon.visit(
      Int16Array.of(1, 2, 3),
      () => {
        calls++
        ctl.abort()
      },
      ctl.signal,
    )
    if (when === "before") ctl.abort()
    await assert.rejects(pending, { code: "ERR_BLOOD_CANCELLED" })
    assert.equal(await addon.twice(40, (x) => x + 1), 42)
    assert.equal(calls, when === "before" ? 0 : 1)
    assert.equal(getEventListeners(ctl.signal, "abort").length, 0)
  }
})

test("worker termination wakes a native caller waiting for JavaScript", async () => {
  const worker = new Worker(
    `
    const {parentPort,workerData}=require("node:worker_threads")
    const addon=require(workerData)
    addon.twice(1,x=>{
      parentPort.postMessage("waiting")
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0)
      return x
    })
  `,
    { eval: true, workerData: binary },
  )
  assert.deepEqual(await once(worker, "message"), ["waiting"])
  assert.equal(await worker.terminate(), 1)
  assert.equal(await addon.twice(40, (x) => x + 1), 42)
})

test("an idle worker with blocked JS can close while callbacks are queued", async () => {
  const worker = new Worker(
    `
    const {parentPort,workerData}=require("node:worker_threads")
    const addon=require(workerData)
    for(let i=0;i<16;i++) addon.twice(i,n=>n+1)
    parentPort.postMessage("queued")
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0)
  `,
    { eval: true, workerData: binary },
  )
  assert.deepEqual(await once(worker, "message"), ["queued"])
  assert.equal(await worker.terminate(), 1)
  assert.equal(await addon.twice(40, (x) => x + 1), 42)
})

test("calling workers get callbacks in their own environment and exit normally", async () => {
  await Promise.all(
    [1, 2].map(async (offset) => {
      const worker = new Worker(
        `
      const {parentPort,workerData,threadId}=require("node:worker_threads")
      const addon=require(workerData.binary)
      const ids=[]
      addon.twice(40,n=>{ ids.push(threadId); return n+workerData.offset }).then(n=>parentPort.postMessage([ids,n]))
    `,
        { eval: true, workerData: { binary, offset } },
      )
      const id = worker.threadId
      const messages = []
      worker.on("message", (x) => messages.push(x))
      assert.deepEqual(await once(worker, "exit"), [0])
      assert.deepEqual(messages, [[[id, id], 40 + 2 * offset]])
    }),
  )
})

test("worker callbacks own text and offset byte views until Blood copies them", async () => {
  const tasks = Array.from({ length: 16 }, async (_, i) => {
    const text = "ሰላም\0" + i
    const pending = addon.decorate(text, (s, n) => n + "[" + s + "]")
    assert.ok(pending instanceof Promise)
    assert.equal(await pending, "2[1[" + text + "]]")
    const buffer = Buffer.from([255, i, 0, i + 1, 255])
    const copy = addon.transform_bytes(buffer.subarray(1, 4), (value) => {
      assert.deepEqual([...value], [i, 0, i + 1])
      const out = Buffer.from([0, 1, i, 3, 0])
      queueMicrotask(() => out.fill(0))
      return out.subarray(1, 4)
    })
    buffer.fill(0)
    assert.deepEqual([...(await copy)], [1, i, 3])
  })
  await Promise.all(tasks)
  const ctl = new AbortController()
  await assert.rejects(
    addon.decorate(
      "abort",
      (text) => {
        ctl.abort()
        return text
      },
      ctl.signal,
    ),
    { code: "ERR_BLOOD_CANCELLED" },
  )
  await assert.rejects(
    addon.transform_bytes(Buffer.alloc(1), () => "bad"),
    { code: "ERR_INVALID_ARG_TYPE" },
  )
})
