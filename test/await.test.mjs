import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once, getEventListeners } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-await-"))
const entry = join(dir, "await.blood")
const sample = fileURLToPath(new URL("../examples/await.blood", import.meta.url))
const require = createRequire(import.meta.url)
let addon, binary
before(() => {
  writeFileSync(
    entry,
    readFileSync(sample, "utf8") +
      `
/// @js async await
pub fn label(x:str, f:str -> str) -> str { f(x) }
/// @js await
pub fn bytes(x:[u8], f:[u8] -> Vec<u8>) -> Vec<u8> { f(x) }
/// @js await
pub fn multi(x:i32, f:i32 -> i32, g:i32 -> i32) -> i32 { g(f(x)) }
/// @js async
pub fn increment(x:i32) -> i32 { x + 1 }
/// @js async
pub fn strict(x:i32, f:i32 -> i32) -> i32 { f(x) }
pub fn sync(x:i32, f:i32 -> i32) -> i32 { f(x) }
`,
  )
  binary = build({ entry, outDir: join(dir, "native"), release: true }).binary
  addon = require(binary)
})
after(() => rmSync(dir, { recursive: true, force: true }))

test("await accepts immediate replies and reads promised scalar, byte, text and void replies in order", async () => {
  assert.equal(await addon.applyTwice(40, (x) => x + 1), 42)
  assert.equal(
    await addon.multi(
      20,
      async (x) => x * 2,
      async (x) => x + 2,
    ),
    42,
  )
  assert.equal(await addon.label("አ\0", async (s) => s + "海"), "አ\0海")
  const bytes = Uint8Array.of(1, 2, 3)
  const pending = addon.bytes(bytes, async (b) => b.subarray(1))
  bytes.fill(0)
  assert.deepEqual(await pending, Buffer.from([2, 3]))
  const items = []
  await addon.visit(Int16Array.of(1, 2, 3), async (x) => {
    items.push(x)
    await new Promise((resolve) => setImmediate(resolve))
    items.push(-x)
  })
  assert.deepEqual(items, [1, -1, 2, -2, 3, -3])
  await assert.rejects(
    addon.strict(0, async (x) => x),
    { code: "ERR_INVALID_ARG_TYPE" },
  )
  assert.throws(() => addon.sync(0, async (x) => x), { code: "ERR_INVALID_ARG_TYPE" })
})

test("promised replies propagate the exact rejection once and recover after conversion errors", async () => {
  for (const reason of [null, undefined, "bad", 42, new Error("bad"), { code: "problem" }]) {
    let count = 0
    await assert.rejects(
      addon.applyTwice(1, async () => {
        count++
        throw reason
      }),
      (e) => Object.is(e, reason),
    )
    assert.equal(count, 1)
  }
  await assert.rejects(
    addon.applyTwice(1, async () => 0.25),
    { code: "ERR_OUT_OF_RANGE" },
  )
  await assert.rejects(
    addon.label("", async () => 42),
    { code: "ERR_INVALID_ARG_TYPE" },
  )
  await assert.rejects(
    addon.bytes(Buffer.alloc(0), async () => null),
    { code: "ERR_INVALID_ARG_TYPE" },
  )
  const error = new Error("direct")
  await assert.rejects(
    addon.applyTwice(1, () => {
      throw error
    }),
    (e) => e === error,
  )
  assert.equal(await addon.applyTwice(40, async (x) => x + 1), 42)
})

test("waiting on JS leaves the only libuv worker free for file I/O and nested Blood calls", () => {
  const program = `
 import {readFile} from "node:fs/promises"
 import {createRequire} from "node:module"
 import assert from "node:assert/strict"
 const api=createRequire(import.meta.url)(process.argv[1])
 const result=await Promise.all(Array.from({length:8},(_,i)=>api.applyTwice(i,async x=>{
   assert.ok((await readFile(process.argv[2])).length>0)
   const n=await api.increment(x)
   return api.applyTwice(n,async value=>value+1)
 })))
 assert.deepEqual(result,[6,7,8,9,10,11,12,13])
 `
  execFileSync(process.execPath, ["--input-type=module", "-e", program, binary, entry], {
    cwd: dir,
    env: { ...process.env, UV_THREADPOOL_SIZE: "1" },
    timeout: 15000,
  })
})

test("returning the awaiting Blood call rejects the cycle and releases its worker", () => {
  const program = `
 import assert from "node:assert/strict"
 import {getEventListeners} from "node:events"
 import {createRequire} from "node:module"
 const api=createRequire(import.meta.url)(process.argv[1])
 const {signal}=new AbortController()
 const task=api.applyTwice(1,()=>task,signal)
 await assert.rejects(task,{name:"TypeError",code:"ERR_BLOOD_CALLBACK_CYCLE"})
 assert.equal(getEventListeners(signal,"abort").length,0)
 const visit=api.visit(Int16Array.of(1),()=>visit)
 await assert.rejects(visit,{name:"TypeError",code:"ERR_BLOOD_CALLBACK_CYCLE"})
 assert.equal(await api.applyTwice(40,async n=>n+1),42)
 `
  execFileSync(
    process.execPath,
    ["--unhandled-rejections=strict", "--input-type=module", "-e", program, binary],
    {
      cwd: dir,
      timeout: 5000,
    },
  )
})

test("abort detaches pending and late Promise replies without retaining the native thread", async () => {
  const already = AbortSignal.abort()
  await assert.rejects(
    addon.applyTwice(1, () => assert.fail(), already),
    { code: "ERR_BLOOD_CANCELLED" },
  )
  for (const mode of ["inline", "fulfill", "reject", "never"]) {
    const controller = new AbortController()
    const ready = Promise.withResolvers()
    const reply = Promise.withResolvers()
    let calls = 0
    const task = addon.applyTwice(
      1,
      () => {
        calls++
        ready.resolve()
        if (mode === "inline") controller.abort()
        return reply.promise
      },
      controller.signal,
    )
    const checked = assert.rejects(task, { code: "ERR_BLOOD_CANCELLED" })
    await ready.promise
    controller.abort()
    await checked
    assert.equal(await addon.applyTwice(40, async (x) => x + 1), 42)
    if (mode === "fulfill") reply.resolve(2)
    else if (mode !== "never") reply.reject(new Error("late"))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls, 1)
    assert.equal(getEventListeners(controller.signal, "abort").length, 0)
  }
})

test("a JS worker can exit with an unsettled Promise callback", async () => {
  const worker = new Worker(
    `
   const {parentPort,workerData}=require("node:worker_threads")
   require(workerData).applyTwice(1,()=>{parentPort.postMessage("waiting");return new Promise(()=>{})})
 `,
    { eval: true, workerData: binary },
  )
  assert.deepEqual(await once(worker, "message"), ["waiting"])
  assert.equal(await worker.terminate(), 1)
  assert.equal(await addon.applyTwice(40, async (x) => x + 1), 42)
})

test("source imports, declarations and WebAssembly validate the await contract", async () => {
  const esm = await import(pathToFileURL(join(dir, "native/index.js")))
  assert.equal(esm.applyTwice, addon.applyTwice)
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
   import assert from "node:assert/strict"
   import {applyTwice} from "./examples/await.blood"
   assert.equal(await applyTwice(40,async x=>x+1),42)
 `,
  ])
  assert.throws(() => buildWasm({ entry, outDir: join(dir, "web") }), { code: "ERR_BLOOD_ASYNC" })
  for (const bad of [
    "/// @js await\npub fn run(x:i32) -> i32 { x }",
    "/// @js await await\npub fn run(f:i32 -> i32) {}",
  ])
    assert.throws(() => parseModule("namespace tasks\n" + bad), SyntaxError)
  writeFileSync(join(dir, "await.d.blood.ts"), generateTypes({ entry }))
  writeFileSync(
    join(dir, "app.mts"),
    `
 import {applyTwice,strict} from "./native/index.js"
 import {label,visit} from "./await.blood"
 const a:Promise<number>=applyTwice(1,async n=>n+1)
 const b:Promise<string>=label("x",s=>Promise.resolve(s))
 const c:Promise<void>=visit(new Int16Array(),async n=>{})
 // @ts-expect-error The reply must resolve to a number.
 applyTwice(1,async n=>String(n))
 // @ts-expect-error Ordinary pool callbacks require immediate replies.
 strict(1,async n=>n)
 `,
  )
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      "--noEmit",
      "--strict",
      "--allowArbitraryExtensions",
      "--module",
      "nodenext",
      "--target",
      "es2022",
      "app.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})
