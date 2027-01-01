import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-iterators-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/iterators.blood", import.meta.url), "utf8") +
  `
pub enum Level { Low, High }
pub struct Row { pub name: str, pub level: Level, pub tags: Vec<str>, pub scores: Map<str, f64> }
pub struct Rows { priv at: i32 }
pub fn Rows.new() -> Rows { Rows { at: 0 } }
/// @js iterator
pub fn Rows.step(mut rows: Rows) -> Option<Row> {
    rows.at += 1
    if rows.at > 2 { return .None }
    let scores = Map.new<str, f64>()
    scores.insert("__proto__", rows.at.to_f64())
    .Some(Row { name: "ሰላም\\u{0}", level: .High, tags: Vec.new<str>(), scores: scores })
}

/// Return values that JavaScript treats as false before the end.
pub struct Falsy { priv at: i64 }
pub fn Falsy.new(start: i64) -> Falsy { Falsy { at: start } }
/// @js iterator
pub fn Falsy.advance(mut falsy: Falsy) -> Option<i64> {
    falsy.at += 1
    if falsy.at > 0 { .None } else { .Some(falsy.at) }
}
pub struct Blank { priv done: bool }
pub fn Blank.new() -> Blank { Blank { done: false } }
/// @js iterator
pub fn Blank.advance(mut blank: Blank) -> Option<str> {
    if blank.done { return .None }
    blank.done = true
    .Some("")
}

/// Fail at one position and trap at another.
pub struct Faulty { priv at: i32 }
pub fn Faulty.new(start: i32) -> Faulty { Faulty { at: start } }
pub fn Faulty.position(faulty: Faulty) -> i32 { faulty.at }
/// @js iterator
pub fn Faulty.advance(mut faulty: Faulty) -> Result<Option<i32>, str> {
    faulty.at += 1
    assert faulty.at != 10
    if faulty.at == 3 { return .Err("Cannot read item 3.") }
    if faulty.at > 4 { return .Ok(.None) }
    .Ok(.Some(faulty.at))
}
`
const entry = join(dir, "primes.blood")
const syncEntry = join(dir, "sync.blood")
writeFileSync(entry, source)
writeFileSync(syncEntry, source.replace("@js async iterator", "@js iterator"))

let native, web, output
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const wasm = buildWasm({ entry: syncEntry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
})

const first = [2, 3, 5, 7, 11, 13, 17, 19]
for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " iterates an instance with loops, spread, destructuring and delegation", () => {
    const { Primes } = api()
    assert.deepEqual([...new Primes(20)], first)
    assert.deepEqual(Array.from(new Primes(20), String), first.map(String))
    const seen = []
    const primes = new Primes(20)
    for (const prime of primes) {
      seen.push(prime)
      if (prime === 5) break
    }
    // Leaving a loop keeps the position, so a second loop continues from it.
    for (const prime of primes) seen.push(prime)
    assert.deepEqual(seen, first)
    assert.deepEqual([...primes], [])
    const [a, , b] = new Primes(20)
    assert.deepEqual([a, b], [2, 5])
    function* all() {
      yield* new Primes(4)
      yield* new Primes(3)
    }
    assert.deepEqual([...all()], [2, 3, 2])
  })

  test(runtime + " instances follow the iterator protocol and inherit its helpers", () => {
    const { Primes } = api()
    const primes = new Primes(4)
    assert.equal(primes[Symbol.iterator](), primes)
    assert.ok(primes instanceof Primes && primes instanceof Iterator)
    assert.deepEqual(primes.next(), { value: 2, done: false })
    assert.deepEqual(primes.next("ignored"), { value: 3, done: false })
    assert.deepEqual(primes.next(), { value: undefined, done: true })
    assert.deepEqual(primes.next(), { value: undefined, done: true })
    assert.equal(primes.return, undefined)
    assert.deepEqual(
      new Primes(100)
        .filter((n) => n % 4 === 1)
        .take(3)
        .toArray(),
      [5, 13, 17],
    )
    assert.deepEqual(Object.getOwnPropertyNames(Primes.prototype).sort(), [
      "constructor",
      "dispose",
      "next",
    ])
  })

  test(runtime + " converts each item and keeps falsy values apart from the end", () => {
    const { Rows, Falsy, Blank } = api()
    const rows = [...new Rows()]
    assert.equal(rows.length, 2)
    const scores = JSON.parse('{"__proto__":2}')
    assert.deepEqual(rows[1], { name: "ሰላም\0", level: "High", tags: [], scores })
    assert.deepEqual([...new Falsy(-3n)], [-2n, -1n, 0n])
    assert.deepEqual([...new Blank()], [""])
  })

  test(
    runtime + " reports failures without losing the position and refuses other receivers",
    () => {
      const { Primes, Faulty } = api()
      const faulty = new Faulty(0)
      const seen = []
      assert.throws(
        () => {
          for (const item of faulty) seen.push(item)
        },
        { code: "ERR_BLOOD_RESULT", message: "Cannot read item 3." },
      )
      assert.deepEqual(seen, [1, 2])
      assert.deepEqual([...faulty], [4])
      assert.equal(faulty.position(), 5)
      faulty.dispose()
      assert.throws(() => [...faulty], { code: "ERR_BLOOD_DISPOSED" })
      const { next } = Primes.prototype
      for (const other of [{}, new Faulty(0), Object.create(Primes.prototype)])
        assert.throws(() => next.call(other), TypeError)
      const primes = new Primes(20)
      primes[Symbol.dispose]()
      assert.throws(() => primes.next(), { code: "ERR_BLOOD_DISPOSED" })
    },
  )
}

test("a trap closes the iterator", () => {
  const faulty = new native.Faulty(9)
  assert.throws(() => faulty.next(), { code: "ERR_BLOOD_TRAP" })
  assert.throws(() => faulty.next(), { code: "ERR_BLOOD_DISPOSED" })
  assert.deepEqual([...new native.Faulty(3)], [4])
})

test("an async iterator runs each step on a worker", async () => {
  const { Batches } = native
  const batches = new Batches(20, 3)
  assert.equal(batches[Symbol.asyncIterator](), batches)
  assert.equal(batches[Symbol.iterator], undefined)
  const pending = batches.next()
  assert.ok(pending instanceof Promise)
  await assert.rejects(batches.next(), { code: "ERR_BLOOD_BUSY" })
  assert.deepEqual(await pending, { value: Uint32Array.of(2, 3, 5), done: false })
  await assert.rejects(batches.next(AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  const rest = []
  for await (const batch of batches) rest.push(...batch)
  assert.deepEqual(rest, first.slice(3))
  assert.deepEqual(await batches.next(), { value: undefined, done: true })

  async function* all() {
    yield* new Batches(4, 1)
    yield* new Batches(3, 1)
  }
  assert.deepEqual(await Array.fromAsync(all(), ([n]) => n), [2, 3, 2])
  const counts = await Promise.all(
    [1000, 10_000, 100_000].map(async (limit) => {
      let count = 0
      for await (const batch of new Batches(limit, 500)) count += batch.length
      return count
    }),
  )
  assert.deepEqual(counts, [168, 1229, 9592])
  const stream = Readable.from(new Batches(20, 4))
  assert.deepEqual(await stream.map((batch) => batch.length).toArray(), [4, 4])
  batches.dispose()
  await assert.rejects(batches.next(), { code: "ERR_BLOOD_DISPOSED" })
})

test("loaders and source imports iterate instances that only the loop references", async () => {
  const { Primes } = await import(pathToFileURL(output.esm))
  assert.equal(Primes, native.Primes)
  assert.equal(require(output.cjs).Batches, native.Batches)
  execFileSync(process.execPath, [
    "--expose-gc",
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { Batches, Primes } from ${JSON.stringify(pathToFileURL(entry).href)}
const seen = []
for (const prime of new Primes(20)) {
  gc()
  seen.push(prime)
}
for await (const batch of new Batches(8, 2)) {
  gc()
  seen.push(...batch)
}
assert.deepEqual(seen, [${first}, 2, 3, 5, 7])
`,
  ])
})

test("declarations type each item and the inherited helpers", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry: syncEntry, async: ["Batches.next"] }), types)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Batches, Falsy, Primes, Rows, type Row } from "./native/index.js"
import { instantiate } from "./web/index.js"
for (const prime of new Primes(20)) { const n: number = prime }
for (const value of new Falsy(-3n)) { const n: bigint = value }
const rows: Row[] = [...new Rows()]
const batches = new Batches(20, 3)
for await (const batch of batches) { const view: Uint32Array = batch }
const controller = new AbortController()
const step = await batches.next(controller.signal)
if (step.done) { const end: undefined = step.value } else { const view: Uint32Array = step.value }
const web = await instantiate(new Uint8Array())
const odd: number[] = [...new web.Primes(20)]
const result: IteratorResult<number, undefined> = new web.Primes(20).next()
// @ts-expect-error A worker iterator needs for await.
for (const batch of batches) {}
// @ts-expect-error The step takes no arguments.
new Primes(20).next(1, 2)
`,
  )
  writeFileSync(
    join(dir, "helpers.mts"),
    `
import { Primes } from "./native/index.js"
const names: string[] = new Primes(100).take(3).map((n) => n.toFixed()).toArray()
using primes = new Primes(3)
const iterator: Iterator<number, undefined, unknown> = primes
`,
  )
  const tsc = (file, lib) =>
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
        "--lib",
        lib,
        "--types",
        "node",
        "--typeRoots",
        typeRoots,
        file,
      ],
      { cwd: dir, stdio: "inherit" },
    )
  const typeRoots = join(require.resolve("@types/node/package.json"), "../..")
  tsc("consumer.mts", "es2022,dom")
  tsc("helpers.mts", "esnext,dom")
})

test("unsupported iterator declarations fail at the source line", () => {
  const parse = (declaration, marker = "@js iterator", struct = "") =>
    parseModule(
      `namespace bad\n${struct}\npub struct Steps { priv at: i32 }\npub fn Steps.new() -> Steps { Steps { at: 0 } }\n/// ${marker}\n${declaration}\n`,
      "bad.blood",
    )
  const shape = /bad\.blood:6:8: Use `@js iterator` on a class method/
  for (const declaration of [
    "pub fn free() -> Option<i32> { .None }",
    "pub fn Steps.make() -> Option<i32> { .None }",
    "pub fn Steps.step(s: Steps) -> i32 { 1 }",
    "pub fn Steps.step(s: Steps) -> Result<i32, str> { .Ok(1) }",
    "pub fn Steps.step(s: Steps) { }",
    "pub fn Steps.step(s: Steps, by: i32) -> Option<i32> { .None }",
    "pub fn Steps.copy(s: Steps) -> Steps { Steps.new() }",
    "pub fn Steps.new() -> Steps { Steps { at: 1 } }",
  ])
    assert.throws(() => parse(declaration), shape, declaration)
  const step = "pub fn Steps.step(mut s: Steps) -> Option<i32> { .None }"
  for (const marker of ["@js iterator name=step", "@js get iterator"])
    assert.throws(() => parse(step, marker), shape, marker)
  assert.throws(() => parse(step, "@js iterator iterator"), SyntaxError)
  assert.throws(() => parse(step, "@js iterator", "/// @js external"), /cannot be iterable/)
  assert.throws(() => parse(step, "@js async iterator"), /@js portable/)
  assert.throws(
    () =>
      parse(step + "\n" + step.replace("step", "again").replace("pub", "/// @js iterator\npub")),
    /Duplicate export 'Steps\.next'/,
  )
  assert.throws(
    () => parse(step + "\npub fn Steps.next(s: Steps) -> i32 { 1 }"),
    /Duplicate export 'Steps\.next'/,
  )
  for (const name of ["take", "find", "toArray"])
    assert.throws(
      () => parse(step + `\npub fn Steps.${name}(s: Steps) -> i32 { 1 }`),
      new RegExp(`Rename 'Steps\\.${name}'`),
    )
  const mod = parse(step + "\npub fn Steps.take() -> i32 { 1 }")
  assert.deepEqual(
    mod.functions.map((fn) => [fn.name, fn.bloodName, !!fn.member.iterator]),
    [
      ["Steps.new", undefined, false],
      ["Steps.next", "Steps.step", true],
      ["Steps.take", undefined, false],
    ],
  )
})
