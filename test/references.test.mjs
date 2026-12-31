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

const dir = mkdtempSync(join(tmpdir(), "blood-js-references-"))
const entry = join(dir, "entry.blood")
const require = createRequire(import.meta.url)
const source = readFileSync(new URL("../examples/references.blood", import.meta.url), "utf8")
const invalid = { code: "ERR_BLOOD_REFERENCE" }
let binary, wasm, addon, web, otherAddon, otherWeb
before(async () => {
  const shared =
    source +
    `
@derive(Copy)
/// @js opaque
pub struct JSValue { pub slot: u64 }
pub fn invalid(slot:u64) -> JSReference { JSReference { slot } }
pub fn wrong_scope(value: JSValue) -> JSReference { JSReference { slot: value.slot } }
pub fn wrong_value(item: JSReference) -> JSValue { JSValue { slot: item.slot } }
pub struct Event { pub item: JSReference }
pub fn echo(event:Event) -> Event { event.clone() }
`
  writeFileSync(entry, shared)
  wasm = buildWasm({ entry, outDir: join(dir, "web") })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  web = await instantiate(readFileSync(wasm.binary))
  otherWeb = await instantiate(readFileSync(wasm.binary))
  writeFileSync(
    entry,
    shared +
      `
/// @js await
pub fn later(item: JSReference, wait: i32 -> i32) -> JSReference {
    let _ = wait(1)
    item
}
`,
  )
  binary = build({ entry, outDir: join(dir, "native"), release: true }).binary
  addon = require(binary)
  const other = join(dir, "second.node")
  copyFileSync(binary, other)
  otherAddon = require(other)
})
after(() => rmSync(dir, { recursive: true, force: true }))

for (const platform of ["native", "web"]) {
  test(platform + " resolves live handles across calls and rejects stale slots", () => {
    const m = platform === "web" ? web : addon
    const cyclic = {}
    cyclic.self = cyclic
    const second = m.createReference("other")
    if (platform === "native") assert.ok(types.isExternal(second))
    assert.throws(() => m.wrong_scope("local"), invalid)
    assert.throws(() => m.wrong_value(second), { code: "ERR_BLOOD_VALUE" })
    for (const value of [
      undefined,
      null,
      0,
      -0,
      NaN,
      1n,
      Symbol(),
      () => {},
      cyclic,
      new Map(),
      Uint8Array.of(1),
    ]) {
      const ref = m.createReference(value)
      const mark = new m.Bookmark(ref)
      assert.equal(mark.read(), ref)
      assert.ok(Object.is(m.getReference(mark.read()), value))
      assert.equal(m.choose(ref, second, false), second)
      assert.equal(m.echo({ item: ref }).item, ref)
      m.disposeReference(ref)
      m.disposeReference(ref)
      assert.throws(() => m.getReference(ref), invalid)
      assert.throws(() => m.choose(ref, second, true), invalid)
      assert.throws(() => mark.read(), invalid)
      mark.dispose()
    }
    assert.equal(m.getReference(second), "other")
    m.disposeReference(second)
  })

  test(platform + " checks the originating addon or instance and rejects forged handles", () => {
    const [m, other] = platform === "web" ? [web, otherWeb] : [addon, otherAddon]
    const ref = m.createReference(5)
    const foreign = other.createReference(4)
    for (const fake of [foreign, null, 1n, {}, { slot: 1n }, new Proxy(ref, {})]) {
      assert.throws(() => m.getReference(fake), invalid)
      assert.throws(() => m.disposeReference(fake), invalid)
      assert.throws(() => m.choose(fake, ref, true), invalid)
    }
    for (const method of [m.createReference, m.getReference, m.disposeReference]) {
      assert.throws(() => method(), { code: "ERR_INVALID_ARG_COUNT" })
      assert.throws(() => method(ref, ref), { code: "ERR_INVALID_ARG_COUNT" })
    }
    for (const slot of [0n, (1n << 64n) - 1n]) assert.throws(() => m.invalid(slot), invalid)
    assert.equal(m.getReference(ref), 5)
    assert.equal(other.getReference(foreign), 4)
    other.disposeReference(foreign)
    m.disposeReference(ref)
  })
}

test("the raw addon, ESM and CommonJS loaders share one reference registry", async () => {
  const esm = await import(pathToFileURL(join(dir, "native", "index.js")))
  const cjs = require(join(dir, "native"))
  const ref = esm.createReference(5)
  assert.equal(cjs.getReference(addon.choose(ref, ref, true)), 5)
  cjs.disposeReference(ref)
  assert.throws(() => esm.getReference(ref), invalid)
})

test("direct Blood imports include reference helpers", () => {
  const example = new URL("../examples/references.blood", import.meta.url)
  execFileSync(
    process.execPath,
    [
      "--import",
      "@farming-labs/blood-js/register",
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict"
    import { createReference, Bookmark, getReference, disposeReference } from "${example.href}"
    const ref = createReference(25)
    const mark = new Bookmark(ref)
    assert.equal(getReference(mark.read()), 25)
    disposeReference(ref)
    assert.throws(() => mark.read(), { code: "ERR_BLOOD_REFERENCE" })
    mark.dispose()
  `,
    ],
    { stdio: "inherit" },
  )
})

test("pending calls respect disposal and abort without closing unrelated references", async () => {
  const ref = addon.createReference({})
  assert.equal(await addon.later(ref, async (x) => x), ref)
  const ctl = new AbortController()
  await assert.rejects(
    addon.later(
      ref,
      async (x) => {
        ctl.abort()
        return x
      },
      ctl.signal,
    ),
    { code: "ERR_BLOOD_CANCELLED" },
  )
  assert.equal(await addon.later(ref, async (x) => x), ref)
  await assert.rejects(
    addon.later(ref, async (x) => {
      addon.disposeReference(ref)
      return x
    }),
    invalid,
  )
})

test("worker environments own independent native handles and retire outstanding references", async () => {
  const ref = addon.createReference("main")
  const worker = new Worker(
    `
    const { workerData } = require("node:worker_threads")
    const assert = require("node:assert/strict")
    const m = require(workerData)
    const ref = m.createReference("worker")
    assert.equal(m.getReference(new m.Bookmark(ref).read()), "worker")
    global.keep = ref
  `,
    { eval: true, workerData: binary },
  )
  assert.throws(() => worker.postMessage(ref), { name: "DataCloneError" })
  assert.deepEqual(await once(worker, "exit"), [0])
  assert.equal(addon.getReference(ref), "main")
  addon.disposeReference(ref)
})

test("handles pin live values and pending work but release cycles, disposed values and aborted calls", () => {
  writeFileSync(
    join(dir, "gc.mjs"),
    `
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { setImmediate } from "node:timers/promises"
import { instantiate } from "./web/index.js"

const addon = createRequire(import.meta.url)(process.argv[2])
const web = await instantiate(readFileSync(process.argv[3]))
async function collected(weak) {
  for (let i = 0; i < 32; i++) {
    await setImmediate()
    global.gc()
    if (!weak.deref()) return
  }
  assert.fail("Expected the dropped value to become collectible.")
}
function cycle(m) {
  const item = {}
  item.handle = m.createReference(item)
  return [new m.Bookmark(item.handle), new WeakRef(item), new WeakRef(item.handle)]
}
function dispose(m) {
  const item = {}
  const ref = m.createReference(item)
  m.disposeReference(ref)
  return [ref, new WeakRef(item)]
}
for (const m of [addon, web]) {
  const [mark, value, handle] = cycle(m)
  await collected(value)
  await collected(handle)
  assert.throws(() => mark.read(), { code: "ERR_BLOOD_REFERENCE" })
  mark.dispose()
  const [closed, old] = dispose(m)
  await collected(old)
  assert.throws(() => m.getReference(closed), { code: "ERR_BLOOD_REFERENCE" })
}
const current = await addon.later(addon.createReference({ id: 12 }), async (x) => {
  await setImmediate()
  global.gc()
  return x
})
global.gc()
assert.equal(addon.getReference(current).id, 12)
addon.disposeReference(current)
async function abort() {
  const ctl = new AbortController()
  const value = {}
  const dropped = new WeakRef(value)
  await assert.rejects(addon.later(addon.createReference(value), async (x) => {
    ctl.abort()
    return x
  }, ctl.signal), { code: "ERR_BLOOD_CANCELLED" })
  return dropped
}
await collected(await abort())
`,
  )
  execFileSync(process.execPath, ["--expose-gc", "gc.mjs", binary, wasm.binary], {
    cwd: dir,
    stdio: "inherit",
  })
})

test("TypeScript distinguishes opaque handles, retains payload inference and checks declarations", () => {
  writeFileSync(
    join(dir, "app.mts"),
    `
import { Bookmark, createReference, getReference, disposeReference, type JSReference } from "./native/index.js"
import { instantiate } from "./web/index.js"
const h = createReference({ id: 5 })
const id: number = getReference(h).id
const ref: JSReference = new Bookmark(h).read()
disposeReference(ref)
const m = await instantiate(new Uint8Array())
const label: string = m.getReference(m.createReference("item"))
// @ts-expect-error An object literal is not a native handle.
getReference({ slot: 1n })
// @ts-expect-error A handle from a different module cannot be used.
m.disposeReference(h)
// @ts-expect-error Blood can select a different handle.
const n: number = getReference(ref)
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
  for (const decl of ["pub slot:u32", "pub x:u64", "pub slot:u64, pub y:u64"]) {
    writeFileSync(entry, source.replace("pub slot: u64", decl))
    assert.throws(() => generateTypes({ entry }), /slot/)
  }
  for (const name of ["createReference", "getReference", "disposeReference"]) {
    writeFileSync(entry, source + "\n/// @js name=" + name + "\npub fn collision() {}\n")
    assert.throws(() => generateTypes({ entry }), /[Rr]ename/)
    writeFileSync(entry, source)
    assert.throws(() => generateTypes({ entry, async: [name] }), { code: "ERR_BLOOD_ASYNC" })
  }
})
