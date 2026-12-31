import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { once } from "node:events"
import { Worker } from "node:worker_threads"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-classes-"))
const require = createRequire(import.meta.url)
const fixture = fileURLToPath(new URL("../examples/counter.blood", import.meta.url))
const entry = join(dir, "counter.blood")
let native, web, output
before(async () => {
  writeFileSync(
    entry,
    readFileSync(fixture, "utf8") +
      `
pub struct Greeting { priv name:str }
pub fn Greeting.new(text:str) -> Greeting { Greeting {name:text.clone()} }
pub fn Greeting.text(g:Greeting)->str { g.name.clone() }
pub fn Counter.positive(c:Counter) -> Result<i32,str> {
    if c.total<0 { .Err("negative") } else { .Ok(c.total) }
}
pub fn Counter.test(mut c:Counter, ok:bool) -> i32 { c.total += 1; assert ok; c.total }
pub fn Counter.inspect(c:Counter, f:i32 -> i32) -> i32 { f(c.total) }
pub fn other(x:i32) -> i32 { x+1 }
`,
  )
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const w = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
})
after(() => rmSync(dir, { recursive: true, force: true }))
for (const target of ["native", "web"]) {
  test(target + " constructs independent objects with persistent private Blood state", () => {
    const { Counter, Greeting, other } = target === "native" ? native : web
    assert.equal(Counter.limit(), 100)
    assert.throws(() => Counter(1), TypeError)
    assert.throws(() => new Counter(1.5), RangeError)
    assert.throws(() => new Counter(), TypeError)
    const first = new Counter(20)
    const second = new Counter(-2)
    assert.ok(first instanceof Counter)
    assert.equal(first.total, undefined)
    assert.equal(first.current, 20)
    assert.equal(first.isZero, false)
    first.current = 0
    assert.equal(first.isZero, true)
    assert.equal(second.current, -2)
    assert.throws(() => {
      first.isZero = true
    }, TypeError)
    assert.throws(() => {
      first.current = "20"
    }, TypeError)
    assert.equal(first.current, 0)
    first.current = 20
    assert.equal(first.read_current, undefined)
    assert.equal(first.add(22), 42)
    assert.equal(first.label("n"), "n: 42")
    assert.equal(second.value(), -2)
    assert.throws(() => second.positive(), { code: "ERR_BLOOD_RESULT", message: "negative" })
    second.add(3)
    assert.equal(second.positive(), 1)
    assert.equal(first.value(), 42)
    assert.equal(other(41), 42)
    assert.throws(() => first.add("1"), TypeError)
    assert.equal(first.value(), 42)
    const greeting = new Greeting("مرحبا")
    assert.equal(greeting.text(), "مرحبا")
    assert.throws(() => Counter.prototype.value.call(greeting), TypeError)
    assert.throws(() => Counter.prototype.dispose.call({}), TypeError)
    assert.equal(
      first.inspect((n) => {
        assert.throws(() => first.dispose(), { code: "ERR_BLOOD_BUSY" })
        assert.throws(() => first.current, { code: "ERR_BLOOD_BUSY" })
        assert.throws(
          () => {
            first.current = 2
          },
          { code: "ERR_BLOOD_BUSY" },
        )
        assert.throws(() => first.value(), { code: "ERR_BLOOD_BUSY" })
        return n
      }),
      42,
    )
    first.dispose()
    first.dispose()
    assert.throws(() => first.current, { code: "ERR_BLOOD_DISPOSED" })
    assert.throws(
      () => {
        first.current = 2
      },
      { code: "ERR_BLOOD_DISPOSED" },
    )
    assert.throws(() => first.value(), { code: "ERR_BLOOD_DISPOSED" })
    assert.equal(second.value(), 1)
    second[Symbol.dispose]()
    assert.throws(() => second.add(2), { code: "ERR_BLOOD_DISPOSED" })
    greeting.dispose()
  })
}
test("raw addon, ESM, CJS and direct imports expose a class, never a handle", async () => {
  assert.deepEqual(output.exports, ["Counter", "Greeting", "other"])
  assert.equal(require(output.cjs).Counter, native.Counter)
  assert.equal((await import(pathToFileURL(output.esm))).Counter, native.Counter)
  assert.throws(() => generateTypes({ entry, async: ["Counter"] }), { code: "ERR_BLOOD_ASYNC" })
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
    import { Counter } from "./examples/counter.blood"
    import assert from "node:assert/strict"
    const c = new Counter(20)
    assert.equal(c.add(22),42)
    c.dispose()
  `,
  ])
})
test("declarations expose constructors, instance and static methods, and disposal", () => {
  writeFileSync(
    join(dir, "app.mts"),
    `
import { Counter } from "./native/index.js"
import { instantiate } from "./web/index.js"
const limit: number = Counter.limit()
using count = new Counter(1)
const value: number = count.add(2)
count.current = value
const zero: boolean = count.isZero
// @ts-expect-error A read-only property cannot be assigned.
count.isZero=true
// @ts-expect-error The setter accepts an integer.
count.current="bad"
// @ts-expect-error Private state stays in Blood.
count.total
// @ts-expect-error Constructor arguments are integers.
new Counter("no")
const web = await instantiate(new Uint8Array())
using remote = new web.Counter(2)
const label: string = remote.label("value")
remote.current=2
const other: number=remote.current
// @ts-expect-error A read-only property cannot be assigned.
remote.isZero=false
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
    { cwd: dir },
  )
})

test("worker shutdown and GC release instance state without closing other instances", async () => {
  const parent = new native.Counter(40)
  const spawn = async () => {
    const worker = new Worker(
      `
      const { Counter, Greeting } = require(require("node:worker_threads").workerData)
      const assert = require("node:assert/strict")
      for (let i=0;i<512;i++) {
        const counter = new Counter(i)
        assert.equal(counter.add(1),i+1)
        if (i%2) counter.dispose()
      }
      globalThis.live = new Greeting("still alive")
      assert.equal(live.text(), "still alive")
    `,
      { eval: true, workerData: output.binary },
    )
    assert.deepEqual(await once(worker, "exit"), [0])
  }
  await Promise.all([spawn(), spawn()])
  assert.equal(parent.add(2), 42)
  parent.dispose()
  execFileSync(process.execPath, [
    "--expose-gc",
    "-e",
    `
    const { Greeting }=require(process.argv[1])
    for(let i=0;i<1000;i++) new Greeting(String(i))
    gc()
    setImmediate(()=>require("node:assert/strict").equal(new Greeting("ok").text(),"ok"))
  `,
    output.binary,
  ])
})

test("trapped native methods retire their slot and preserve the original exception", () => {
  const good = new native.Counter(40)
  const stop = new Error("stop inside a method")
  for (const run of ["assert", "callback"]) {
    const c = new native.Counter(10)
    assert.equal(c.test(true), 11)
    if (run === "assert")
      assert.throws(() => c.test(false), { code: "ERR_BLOOD_TRAP", message: /assertion_failed/ })
    else
      assert.throws(
        () =>
          c.inspect(() => {
            throw stop
          }),
        (e) => e === stop,
      )
    assert.throws(() => c.value(), { code: "ERR_BLOOD_DISPOSED" })
    c.dispose()
    c.dispose()
  }
  assert.equal(good.add(2), 42)
  good.dispose()
})
