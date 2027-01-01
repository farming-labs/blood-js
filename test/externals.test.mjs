import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { types } from "node:util"
import { Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-external-"))
const entry = join(dir, "entry.blood")
const require = createRequire(import.meta.url)
const example = new URL("../examples/externals.blood", import.meta.url)
const source = readFileSync(example, "utf8")
const disposed = { code: "ERR_BLOOD_DISPOSED" }
const wrongType = { code: "ERR_BLOOD_RECEIVER" }
let native, web, foreignAddon, foreignWeb, output, wasm

before(async () => {
  writeFileSync(
    entry,
    source +
      `
pub fn Counter.limit() -> i32 { 100 }
pub fn Counter.inspect(c: Counter, f: i32 -> i32) -> i32 { f(c.total) }
pub fn Counter.check(c: Counter, ok: bool) -> i32 { assert ok; c.total }

/// @js external
pub struct Label { priv text: str }
pub fn Label.new(name: str) -> Label { Label { text: name.clone() } }
/// @js name=read
pub fn Label.text(label: Label) -> str { label.text.clone() }

pub struct Boxed { priv number:i32 }
pub fn Boxed.new(n:i32) -> Boxed { Boxed { number: n } }
pub fn Boxed.read(b:Boxed) -> i32 { b.number }

/// @js reference
pub struct JSReference { pub slot: u64 }
`,
  )
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const copy = join(dir, "second.node")
  copyFileSync(output.binary, copy)
  foreignAddon = require(copy)
  wasm = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  web = await instantiate(readFileSync(wasm.binary))
  foreignWeb = await instantiate(readFileSync(wasm.binary))
})
after(() => rmSync(dir, { recursive: true, force: true }))

for (const target of ["native", "web"]) {
  test(target + " owns private Blood values through typed opaque handles", () => {
    const { Counter, Label, Boxed } = target === "native" ? native : web
    const first = Counter(20)
    const second = Counter(3)
    if (target === "native") assert.ok(types.isExternal(first))
    else assert.ok(Object.isFrozen(first))
    assert.deepEqual(Reflect.ownKeys(first), [])
    assert.equal(first.add, undefined)
    assert.throws(() => new Counter(0), TypeError)
    assert.throws(() => Counter(1.1), RangeError)
    assert.equal(Counter.limit(), 100)
    const { add, read, inspect, dispose } = Counter
    assert.equal(add(first, 22), 42)
    assert.equal(read(second), 3)
    assert.throws(() => read(), TypeError)
    assert.throws(() => add(first), { code: "ERR_INVALID_ARG_COUNT" })
    assert.throws(() => add(first, "1"), TypeError)
    assert.throws(() => dispose(first, 1), { code: "ERR_INVALID_ARG_COUNT" })
    assert.equal(
      inspect(first, (value) => {
        assert.throws(() => dispose(first), { code: "ERR_BLOOD_BUSY" })
        assert.throws(() => read(first), { code: "ERR_BLOOD_BUSY" })
        return value
      }),
      42,
    )
    dispose(first)
    dispose(first)
    assert.throws(() => read(first), disposed)
    assert.equal(add(second, 1), 4)
    dispose(second)
    const text = Label("hello λ")
    assert.equal(Label.read(text), "hello λ")
    Label.dispose(text)
    const obj = new Boxed(5)
    assert.equal(obj.read(), 5)
    obj.dispose()
  })

  test(target + " rejects foreign, forged and unrelated native types before reading state", () => {
    const [m, other] = target === "native" ? [native, foreignAddon] : [web, foreignWeb]
    const handle = m.Counter(2)
    const foreign = other.Counter(10)
    const label = m.Label("ok")
    const obj = new m.Boxed(7)
    const ref = m.createReference(handle)
    for (const fake of [
      null,
      {},
      undefined,
      1n,
      0,
      { handle: 1n },
      Object.create(Object.getPrototypeOf(handle)),
      new Proxy(handle, {}),
      label,
      ref,
      foreign,
      obj,
    ]) {
      assert.throws(() => m.Counter.read(fake), wrongType)
      assert.throws(() => m.Counter.dispose(fake), wrongType)
    }
    assert.throws(() => m.getReference(handle), { code: "ERR_BLOOD_REFERENCE" })
    assert.equal(m.getReference(ref), handle)
    assert.equal(m.Counter.read(m.getReference(ref)), 2)
    assert.equal(m.Label.read(label), "ok")
    assert.equal(other.Counter.read(foreign), 10)
    assert.equal(obj.read(), 7)
    m.Counter.dispose(handle)
    assert.equal(m.getReference(ref), handle)
    assert.throws(() => m.Counter.read(m.getReference(ref)), disposed)
    m.disposeReference(ref)
    other.Counter.dispose(foreign)
    m.Label.dispose(label)
    obj.dispose()
  })
}

test("native traps retire one external and keep other values usable", () => {
  const { Counter } = native
  const value = Counter(1)
  const keep = Counter(9)
  assert.throws(() => Counter.check(value, false), { code: "ERR_BLOOD_TRAP" })
  assert.throws(() => Counter.read(value), disposed)
  Counter.dispose(value)
  assert.equal(Counter.read(keep), 9)
  Counter.dispose(keep)
})

test("CommonJS, ESM and direct imports expose the same factory API", async () => {
  const esm = await import(pathToFileURL(output.esm))
  const cjs = require(output.cjs)
  const ref = esm.Counter(2)
  assert.equal(cjs.Counter.add(ref, 1), 3)
  native.Counter.dispose(ref)
  execFileSync(
    process.execPath,
    [
      "--import",
      "@farming-labs/blood-js/register",
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict"
    import { Counter } from "${example.href}"
    const ref = Counter(20)
    assert.equal(Counter.add(ref, 22), 42)
    Counter.dispose(ref)
  `,
    ],
    { stdio: "inherit" },
  )
})

test("worker teardown and garbage collection retire live external handles", async () => {
  const worker = new Worker(
    `
    const { Label } = require(require("node:worker_threads").workerData)
    globalThis.keep = Label("alive")
    require("node:assert/strict").equal(Label.read(keep), "alive")
  `,
    { eval: true, workerData: output.binary },
  )
  const ref = native.Label("main")
  assert.throws(() => worker.postMessage(ref), { name: "DataCloneError" })
  assert.deepEqual(await once(worker, "exit"), [0])
  assert.equal(native.Label.read(ref), "main")
  native.Label.dispose(ref)
  writeFileSync(
    join(dir, "gc.mjs"),
    `
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { setImmediate } from "node:timers/promises"
import { instantiate } from "./web/index.js"
const native = createRequire(import.meta.url)(process.argv[2])
const web = await instantiate(readFileSync(process.argv[3]))
for (const { Label, createReference, getReference, disposeReference } of [native, web]) {
  const kept = createReference(Label("kept"))
  const weak = new WeakRef(Label("collected"))
  for (let i = 0; i < 32 && weak.deref(); i++) {
    await setImmediate()
    global.gc()
  }
  assert.equal(weak.deref(), undefined)
  const handle = getReference(kept)
  disposeReference(kept)
  assert.equal(Label.read(handle), "kept")
  Label.dispose(handle)
}
`,
  )
  execFileSync(process.execPath, ["--expose-gc", "gc.mjs", output.binary, wasm.binary], {
    cwd: dir,
    stdio: "inherit",
  })
})

test("external factories have nominal TypeScript types and reject unsupported declarations", () => {
  writeFileSync(
    join(dir, "app.mts"),
    `
import { Counter, Label, createReference, getReference } from "./native/index.js"
import { instantiate, type Counter as WebCounter } from "./web/index.js"
const ref: Counter = Counter(1)
const copied: Counter = getReference(createReference(ref))
const n: number = Counter.add(ref, 3)
const cap: number = Counter.limit()
const text: string = Label.read(Label("ok"))
Counter.dispose(ref)
const web = await instantiate(new Uint8Array())
const value: WebCounter = web.Counter(1)
const id: number = web.Counter.read(value)
// @ts-expect-error An external factory has no class constructor.
new Counter(1)
// @ts-expect-error An external handle has no methods.
ref.read()
// @ts-expect-error Structural objects are not handles.
Counter.add({}, 1)
// @ts-expect-error Distinct Blood types cannot share a handle.
Counter.read(Label("invalid"))
// @ts-expect-error JSReference has a different owner and purpose.
Counter.dispose(createReference(ref))
// @ts-expect-error A web handle is not a native handle.
Counter.read(value)
// @ts-expect-error A web handle has a distinct Blood type.
web.Counter.dispose(web.Label("invalid"))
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
  for (const [text, message] of [
    [source.replace("pub fn Counter.new", "fn Counter.new"), /constructor/],
    [source.replace("pub struct Counter", "pub enum Counter"), /struct/],
    [source.replace("pub fn Counter.read", "/// @js get\npub fn Counter.read"), /accessor/],
    [source.replace("Counter.read", "Counter.length"), /reserved/],
    [source + "\npub fn bypass(c: Vec<Counter>) -> i32 { 0 }", /'Counter' is a class/],
  ]) {
    writeFileSync(entry, text)
    assert.throws(() => generateTypes({ entry }), message)
  }
})
