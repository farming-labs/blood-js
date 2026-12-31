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

const require = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), "blood-js-portable-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const example = fileURLToPath(new URL("../examples/portable.blood", import.meta.url))
const source = readFileSync(example, "utf8")
const entry = join(dir, "accumulators.blood")
writeFileSync(
  entry,
  source +
    `
/// @js async name=copy
pub fn Accumulator.duplicate(acc:Accumulator) -> Accumulator { Accumulator.new(acc.total) }
/// @js name=checkValue
pub fn Accumulator.check(acc:Accumulator, ok:bool) -> Result<i32,str> {
    if !ok { return .Err("try again") }
    .Ok(acc.total)
}
/// @js async tasks
pub fn Accumulator.offset(acc: Accumulator, items: [i32]) -> Vec<i32> needs { std.tasks.Tasks } {
    let amount = acc.total
    std.tasks.par_map(items) { n => n + amount }
}
/// @js async
pub fn Accumulator.clear(mut acc:Accumulator) { acc.total = 0 }
/// @js async
pub fn Accumulator.crash(acc:Accumulator) -> i32 { assert false; acc.total }
/// @js external portable
pub struct Handle { priv amount: i32 }
pub fn Handle.new(n:i32)->Handle { Handle { amount:n } }
/// @js async
pub fn Handle.load(n:i32)->Handle { Handle.new(n) }
/// @js async
pub fn Handle.add(mut item:Handle,n:i32)->i32 { item.amount+=n; item.amount }
pub fn Handle.read(item:Handle)->i32 { item.amount }
`,
)
const options = { entry, async: ["Accumulator.checkValue"] }
let out, Accumulator, Handle
before(() => {
  out = build({ ...options, outDir: join(dir, "native"), release: true })
  ;({ Accumulator, Handle } = require(out.binary))
})
test("portable factories return independent instances and release failed attempts", async () => {
  assert.equal(require(out.cjs).Accumulator, Accumulator)
  assert.equal((await import(pathToFileURL(out.esm))).Handle, Handle)
  await assert.rejects(Accumulator.load(-1), { code: "ERR_BLOOD_RESULT" })
  await assert.rejects(Accumulator.load(1, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  const { load } = Accumulator
  const a = await load(20)
  const b = await a.copy()
  assert.ok(a instanceof Accumulator && b instanceof Accumulator && a !== b)
  assert.equal(await a.add(22), 42)
  a.dispose()
  assert.equal(b.value, 20)
  assert.equal(await b.add(2), 22)
  assert.equal(await b.clear(), undefined)
  assert.equal(b.value, 0)
  b[Symbol.dispose]()
  await assert.rejects(a.add(1), { code: "ERR_BLOOD_DISPOSED" })
  const h = await Handle.load(20)
  assert.equal(await Handle.add(h, 22), 42)
  await assert.rejects(Handle.add(h, 2, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  assert.equal(Handle.read(h), 42)
  Handle.dispose(h)
  await assert.rejects(Handle.add(h, 3), { code: "ERR_BLOOD_DISPOSED" })
  await assert.rejects(Handle.add({}, 3), { code: "ERR_BLOOD_RECEIVER" })
})
test("one receiver is busy until its callback settles, other instances remain usable", async () => {
  const item = new Accumulator(20)
  const other = new Accumulator(40)
  const entered = Promise.withResolvers()
  const reply = Promise.withResolvers()
  const pending = item.update((n) => {
    entered.resolve(n)
    return reply.promise
  })
  assert.throws(() => item.value, { code: "ERR_BLOOD_BUSY" })
  assert.equal(await entered.promise, 20)
  try {
    await assert.rejects(item.add(3), { code: "ERR_BLOOD_BUSY" })
    assert.throws(() => item.dispose(), { code: "ERR_BLOOD_BUSY" })
    assert.equal(await other.add(2), 42)
  } finally {
    reply.resolve(21)
    other.dispose()
  }
  assert.equal(await pending, 21)
  assert.equal(item.value, 21)
  assert.equal(await item.add(21), 42)
  item.dispose()
})
test("validation and declared errors unlock state while traps retire it", async () => {
  const item = new Accumulator(42)
  const signal = new AbortController().signal
  await assert.rejects(item.add("wrong"), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(item.add(1, {}), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(item.add(1, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  await assert.rejects(item.checkValue(false, signal), { code: "ERR_BLOOD_RESULT" })
  assert.equal(getEventListeners(signal, "abort").length, 0)
  assert.equal(await item.checkValue(true), 42)
  await assert.rejects(item.crash(), { code: "ERR_BLOOD_TRAP" })
  assert.throws(() => item.value, { code: "ERR_BLOOD_DISPOSED" })
  item.dispose()
  const second = new Accumulator(2)
  const cause = new Error("callback failed")
  await assert.rejects(
    second.update(async () => {
      throw cause
    }),
    (e) => e === cause,
  )
  assert.throws(() => second.value, { code: "ERR_BLOOD_DISPOSED" })
  second.dispose()
})
test("abort keeps an active method exclusive until its callback thread has finished", () => {
  // Observe teardown in a process with no test runner or other live callback channels.
  execFileSync(process.execPath, [
    "--input-type=module",
    "-e",
    `
    import assert from "node:assert/strict"
    import { createHook } from "node:async_hooks"
    import { getEventListeners, once } from "node:events"
    import { createRequire } from "node:module"
    const { Accumulator } = createRequire(import.meta.url)(process.argv[1])
    const controller = new AbortController()
    const entered = Promise.withResolvers()
    const item = new Accumulator(42)
    let id, destroyed = false
    const hook = createHook({
      init(resource, type) {
        if (type === "blood:callback") id = resource
      },
      destroy(resource) {
        if (resource === id) destroyed = true
      },
    }).enable()
    const work = item.update(() => {
      entered.resolve()
      return new Promise(() => {})
    }, controller.signal)
    await entered.promise
    assert.ok(id)
    const drained = once(process, "beforeExit")
    const rejected = assert.rejects(work, { code: "ERR_BLOOD_CANCELLED" })
    controller.abort()
    assert.throws(() => item.dispose(), { code: "ERR_BLOOD_BUSY" })
    await rejected
    await drained
    hook.disable()
    assert.ok(destroyed)
    assert.equal(getEventListeners(controller.signal, "abort").length, 0)
    assert.throws(() => item.value, { code: "ERR_BLOOD_DISPOSED" })
    item.dispose()
  `,
    out.binary,
  ])
})

test("an unselected portable class stays synchronous on WebAssembly", async () => {
  const file = join(dir, "sync.blood")
  writeFileSync(file, source.replaceAll("/// @js async\n", "").replace("/// @js await\n", ""))
  const result = buildWasm({ entry: file, outDir: join(dir, "sync") })
  const api = await (
    await import(pathToFileURL(result.esm))
  ).instantiate(readFileSync(result.binary))
  const item = api.Accumulator.load(40)
  assert.equal(item.add(2), 42)
  assert.equal(item.value, 42)
  item.dispose()
})

test("portable state survives GC while in flight and workers can close with a pending method", async () => {
  execFileSync(
    process.execPath,
    [
      "--expose-gc",
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict"
    import {createRequire} from "node:module"
    const {Accumulator}=createRequire(import.meta.url)(process.argv[1])
    const instance = new Accumulator(20)
    assert.deepEqual(await instance.offset(Int32Array.of(1,22)), Int32Array.of(21,42))
    instance.dispose()
    const gate=Promise.withResolvers()
    const entered=Promise.withResolvers()
    const work=new Accumulator(40).update(n=>{entered.resolve(n);return gate.promise})
    assert.equal(await entered.promise,40)
    for(let i=0;i<4;i++){gc();await new Promise(setImmediate)}
    gate.resolve(42)
    assert.equal(await work,42)
    for(let i=0;i<32;i++) {
      const result=await Accumulator.load(i)
      assert.equal(await result.add(1),i+1)
      result.dispose()
    }
  `,
      out.binary,
    ],
    { env: { ...process.env, BLOOD_THREADS: "2" } },
  )
  const worker = new Worker(
    `
    const {parentPort,workerData}=require("node:worker_threads")
    const {Accumulator}=require(workerData)
    new Accumulator(0).update(()=>{parentPort.postMessage("waiting");return new Promise(()=>{})})
  `,
    { eval: true, workerData: out.binary },
  )
  assert.deepEqual(await once(worker, "message"), ["waiting"])
  assert.equal(await worker.terminate(), 1)
  const item = await Accumulator.load(42)
  assert.equal(item.value, 42)
  item.dispose()
})
test("the typed and direct APIs preserve portable workers without making constructors async", async () => {
  assert.equal(readFileSync(out.types, "utf8"), generateTypes(options))
  writeFileSync(
    join(dir, "consumer.mts"),
    `
   import {Accumulator,Handle} from "./native/index.js"
   const value: Accumulator=new Accumulator(40)
   const loaded: Promise<Accumulator>=Accumulator.load(20)
   const copy: Promise<Accumulator>=value.copy()
   const n: Promise<number>=value.add(2,new AbortController().signal)
   const current: number=value.value
   const h: Handle=await Handle.load(22)
   const m: Promise<number>=Handle.add(h,20)
   // @ts-expect-error A method is asynchronous.
   const wrong: number=value.add(2)
   // @ts-expect-error Accessors are synchronous.
   value.value()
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
      "consumer.mts",
    ],
    { cwd: dir },
  )
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
   import assert from "node:assert/strict"
   import {Accumulator} from ${JSON.stringify(pathToFileURL(example).href)}
   const c=await Accumulator.load(40)
   assert.equal(await c.add(2),42)
   c.dispose()
  `,
  ])
  for (const name of ["Accumulator", "Accumulator.new", "Accumulator.value", "Handle.new"])
    assert.throws(() => generateTypes({ entry, async: [name] }), { code: "ERR_BLOOD_ASYNC" })
  for (const bad of [
    source.replace("@js portable", ""),
    source.replace("@js portable", "@js portable unknown"),
    source.replace("pub fn Accumulator.new", "/// @js async\npub fn Accumulator.new"),
    source.replace("@js get", "@js async get"),
    "namespace demo\n/// @js portable\npub struct Plain { pub n:i32 }\npub fn value()->i32 { 1 }",
    "namespace demo\n/// @js portable\npub enum Bad { A,B }\npub fn value()->i32 { 1 }",
  ])
    assert.throws(() => parseModule(bad), SyntaxError)
  assert.throws(() => buildWasm({ entry, outDir: join(dir, "web") }), { code: "ERR_BLOOD_ASYNC" })
})
