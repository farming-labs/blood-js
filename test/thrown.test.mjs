import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-thrown-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
// A Blood type, and values that arrive unchanged.
const contents = {
  Number: ["f64", [1.5, -0]],
  Whole: ["u32", [0, 4294967295]],
  Big: ["i64", [-(2n ** 63n), 7n]],
  Flag: ["bool", [true, false]],
  Text: ["str", ["", "ሰላም\0", "a".repeat(200)]],
  Bytes: ["Vec<u8>", [Uint8Array.of(), Uint8Array.of(1, 2)]],
  Floats: ["Vec<f64>", [Float64Array.of(1.5, -2)]],
  Key: ["[u8; 3]", [Uint8Array.of(1, 2, 3)]],
  Words: ["Vec<str>", [[], ["a", "海"]]],
  Hue: ["Color", ["Red", "Green"]],
  Gain: ["Level", [0, 9]],
  Day: ["JSDate", [new Date(-5)]],
  Pair: ["(u32, str)", [[3, "b"]]],
  Lookup: ["Map<str, Row>", [{ b: { id: 1, name: "" } }, {}]],
  Unique: ["Set<str>", [new Set(["b", "a"])]],
  Line: ["Row", [{ id: 9, name: "x" }]],
  News: ["Event", [{ tag: "Idle" }, { tag: "Sent", value: { id: 1, name: "n" } }]],
  Chain: ["Node", [{ value: 1, next: { value: 2, next: null } }]],
  Title: ["Title", ["", "b"]],
  Any: ["JSValue", [Symbol("any"), null]],
  Data: ["std.json.Value", [null, { a: [true, "b"] }]],
  Perhaps: ["Option<str>", [null, ""]],
}
const source =
  readFileSync(new URL("../examples/ledger.blood", import.meta.url), "utf8") +
  `
/// @js date
pub struct JSDate { pub milliseconds: i64 }
/// @js opaque
pub struct JSValue { pub slot: u64 }
/// @js transparent
pub struct Title { pub text: str }
pub enum Color { Red, Green }
pub type Level = u8 where self < 10
pub struct Row { pub id: u32, pub name: str = "none" }
pub enum Event { Idle, Sent(Row) }
pub struct Node { pub value: u32, pub next: Option<Box<Node>> = .None }
/// @js error
@derive(Show)
pub enum Own { Empty, Odd { n: u32 } }
@derive(Show)
pub struct Plain { pub text: str }

${Object.entries(contents)
  .map(
    ([
      name,
      [type],
    ]) => `pub fn ask${name}(reply: () -> ${type} fails E) -> ${type} fails E { reply()? }
pub fn tell${name}(value: ${type}, see: (${type}, move ${type}) -> () fails E) fails E {
    see(value, value.clone())?
}`,
  )
  .join("\n")}

pub fn braces(step: u32 -> u32 fails E) -> u32 fails { E } { step(step(1)?)? }
// Blood lets a function leave out the clause.
pub fn bare(step: u32 -> u32 fails E) -> u32 { step(1)? }
pub fn beside(n: u32, step: u32 -> u32 fails E) -> u32 fails { Own, E } {
    if n == 0 { fail .Empty }
    if n % 2 == 1 { fail .Odd { n: n } }
    step(n)?
}
pub fn many(n: u32, step: u32 -> u32 fails E) -> u32 fails { E, Own, std.sys.IoError, Plain } {
    match n {
        0 => { fail Own.Empty },
        1 => { fail std.sys.IoError { kind: .NotFound, path: "here" } },
        2 => { fail Plain { text: "plain" } },
        _ => step(n)?,
    }
}
pub fn text(n: u32, step: u32 -> u32 fails E) -> Result<Row, str> {
    if n == 0 { return .Err("zero") }
    .Ok(Row { id: step(n)? })
}
pub fn typed(n: u32, step: u32 -> () fails E) -> Result<(), Own> fails E {
    if n == 0 { return .Err(.Empty) }
    step(n)?
    .Ok(())
}
/// @js external
pub fn series(n: u64, step: u64 -> f64 fails E) -> Vec<f64> fails E {
    let out = Vec.new<f64>()
    for i in 0u64..n { out.push(step(i)?) }
    out
}
pub fn guarded(n: u32 = 2, step: u32 -> u32 fails E) -> u32 fails E requires n > 0 { step(n)? }
/// @js types=u32 name=eachNumber
/// @js types=Row name=eachRow
pub fn each<T: Clone>(items: Vec<T>, change: T -> T fails E) -> Vec<T> fails E {
    let out = Vec.new<T>()
    for item in items { out.push(change(item)?) }
    out
}
pub fn Row.change(move row: Row, change: (move Row) -> Row fails E) -> Row fails E { change(move row)? }

pub fn order(log: str -> () fails E, quiet: str -> ()) fails { Own, E } {
    defer log("last")?
    defer quiet("quiet")
    log("first")?
    fail .Empty
}
pub fn broken(step: () -> () fails E) fails E {
    defer { assert false }
    step()?
}
/// Holds about two megabytes while JavaScript runs.
pub fn heavy(names: Vec<str>, pick: u32 -> u32 fails E) -> u64 fails E {
    let copies = Vec.new<str>()
    for i in 0u32..1000 {
        for name in names { copies.push("\${name} $i") }
    }
    let n = pick(copies.len().to_u32())?
    copies[n.to_u64()].len
}

pub struct Counter { priv n: u32 }
pub fn Counter.new(start: () -> u32 fails E) -> Counter fails E { Counter { n: start()? } }
pub fn Counter.add(mut counter: Counter, step: u32 -> u32 fails E) -> u32 fails E {
    counter.n += 1
    counter.n = step(counter.n)?
    counter.n
}
pub fn Counter.join(mut counter: Counter, other: Counter, step: (u32, u32) -> u32 fails E) -> Counter {
    counter.n = step(counter.n, other.n)?
    Counter { n: counter.n }
}
pub fn Counter.split(counter: Counter, step: u32 -> u32 fails E) -> Vec<Counter> fails E {
    let out = Vec.new<Counter>()
    for i in 0u32..3 { out.push(Counter { n: step(counter.n + i)? }) }
    out
}
pub fn Counter.ask(step: () -> u32 fails E) -> u32 fails E { step()? }
/// @js get name=count
pub fn Counter.read(counter: Counter) -> u32 { counter.n }

/// @js portable
pub struct Meter { priv n: u32 }
pub fn Meter.new() -> Meter { Meter { n: 0 } }
/// @js get name=count
pub fn Meter.read(meter: Meter) -> u32 { meter.n }
/// @js async
pub fn Meter.add(mut meter: Meter, step: u32 -> u32 fails E) -> u32 fails E {
    meter.n += 1
    meter.n = step(meter.n)?
    meter.n
}
/// @js async
pub fn gather(items: Vec<str>, read: str -> Row fails E) -> Result<Vec<Row>, Own> fails E {
    if items.len() == 0 { return .Err(.Empty) }
    let out = Vec.new<Row>()
    for item in items { out.push(read(item)?) }
    .Ok(out)
}
/// @js await
pub fn load(items: Vec<str>, read: str -> str fails E, close: str -> () fails E) -> Vec<str> fails { Own, E } {
    if items.len() == 0 { fail .Empty }
    let out = Vec.new<str>()
    for item in items {
        defer close(item)?
        out.push(read(item)?)
    }
    out
}
`
const entry = join(dir, "thrown.blood")
writeFileSync(entry, source)
let native, web, output, wasm
const load = async () =>
  (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
before(async () => {
  output = build({ entry, outDir: join(dir, "native") })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(
    webEntry,
    source.replace(/\/\/\/ @js await\n[^]*$/, "").replace(/^\/\/\/ @js async\n/gm, ""),
  )
  wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web") })
  web = await load()
})

const caught = (run) => {
  try {
    run()
  } catch (error) {
    return { error }
  }
  assert.fail("Nothing was thrown.")
}
const raise = (error) => () => {
  throw error
}
const values = [
  new RangeError("a"),
  undefined,
  null,
  0,
  "",
  Symbol("s"),
  Object.freeze({ code: 1 }),
  () => {},
  Promise.resolve(1),
]
const wrong = { name: "TypeError", code: "ERR_INVALID_ARG_TYPE" }
// Node returns a Buffer for bytes.
const plain = (value) => (Buffer.isBuffer(value) ? new Uint8Array(value) : value)

test("a callback with any kind of result can throw", () => {
  const error = new Error("no")
  for (const api of [native, web]) {
    for (const [name, [, samples]] of Object.entries(contents)) {
      for (const value of samples) {
        assert.deepEqual(plain(api["ask" + name](() => value)), value, name)
        const seen = []
        api["tell" + name](value, (...items) => void seen.push(...items.map(plain)))
        assert.deepEqual(seen, [value, value], name)
      }
      assert.equal(caught(() => api["ask" + name](raise(error))).error, error, name)
      assert.equal(caught(() => api["tell" + name](samples[0], raise(error))).error, error, name)
      // Every JavaScript value is a correct reply for a JSValue.
      if (name !== "Any") assert.throws(() => api["ask" + name](() => Symbol()), wrong, name)
    }
    for (const value of values) {
      assert.equal(caught(() => api.braces(raise(value))).error, value)
      assert.equal(caught(() => api.text(1, raise(value))).error, value)
    }
  }
})

test("an exception stands beside the other errors of a function", () => {
  const error = new Error("no")
  const fail = raise(error)
  const thrown = (run) => assert.equal(caught(run).error, error)
  for (const api of [native, web]) {
    assert.equal(
      api.braces((n) => n + 1),
      3,
    )
    assert.equal(
      api.braces((n) => (n === 1 ? 5 : n)),
      5,
    )
    thrown(() => api.braces((n) => (n === 1 ? 5 : fail())))
    thrown(() => api.bare(fail))
    assert.throws(() => api.beside(0, fail), { code: "Empty", message: "Own.Empty" })
    assert.throws(() => api.beside(1, fail), { code: "Odd", value: { n: 1 } })
    thrown(() => api.beside(2, fail))
    assert.equal(
      api.beside(2, (n) => n),
      2,
    )
    assert.throws(() => api.many(0, fail), { code: "Empty" })
    assert.throws(() => api.many(1, fail), { code: "ENOENT", path: "here" })
    assert.throws(() => api.many(2, fail), { code: "ERR_BLOOD_RESULT" })
    thrown(() => api.many(3, fail))
    assert.equal(
      api.many(3, (n) => n),
      3,
    )
    assert.throws(() => api.text(0, fail), { code: "ERR_BLOOD_RESULT", message: "zero" })
    thrown(() => api.text(1, fail))
    assert.deepEqual(
      api.text(1, (n) => n),
      { id: 1, name: "none" },
    )
    assert.throws(() => api.typed(0, fail), { code: "Empty" })
    thrown(() => api.typed(1, fail))
    assert.equal(
      api.typed(1, () => {}),
      undefined,
    )
    thrown(() => api.series(3n, fail))
    assert.deepEqual(api.series(3n, Number), Float64Array.of(0, 1, 2))
    assert.throws(() => api.guarded(0, fail), { code: "ERR_BLOOD_REQUIRES" })
    thrown(() => api.guarded(undefined, fail))
    assert.equal(
      api.guarded(undefined, (n) => n),
      2,
    )
    thrown(() => api.eachNumber(Uint32Array.of(1), fail))
    assert.deepEqual(
      api.eachNumber(Uint32Array.of(1, 2), (n) => n * 2),
      Uint32Array.of(2, 4),
    )
    const row = { id: 1, name: "a" }
    thrown(() => api.eachRow([row, row], fail))
    assert.deepEqual(
      api.eachRow([row, row], ({ id }) => ({ id: id + 1 })),
      Array(2).fill({ id: 2, name: "none" }),
    )
    thrown(() => api.Row.change(row, fail))
    assert.deepEqual(
      api.Row.change(row, (item) => ({ ...item, id: 5 })),
      { id: 5, name: "a" },
    )
  }
})

test("Blood leaves a function that fails in order", async () => {
  for (const api of [native, await load()]) {
    const seen = []
    const quiet = (text) => void seen.push(text)
    const stop =
      (...texts) =>
      (text) => {
        seen.push(text)
        if (texts.includes(text)) throw text
      }
    // The first failure wins, whichever side it comes from.
    assert.equal(caught(() => api.order(stop("first", "last"), quiet)).error, "first")
    assert.equal(caught(() => api.order(stop("first"), quiet)).error, "first")
    assert.equal(caught(() => api.order(stop("last"), quiet)).error.code, "Empty")
    assert.deepEqual(seen, Array(3).fill(["first", "quiet", "last"]).flat())
    // The callbacks of an inner call only concern that call.
    assert.equal(
      api.braces(() => {
        if (api === native) assert.equal(caught(() => api.braces(raise("inner"))).error, "inner")
        return 4
      }),
      4,
    )
    // A callback without `fails E` still stops Blood.
    assert.equal(caught(() => api.order(quiet, raise("quiet"))).error, "quiet")
    if (api === native) {
      assert.equal(caught(() => api.braces(() => api.braces(raise("deep")))).error, "deep")
      assert.equal(caught(() => api.broken(raise("before"))).error, "before")
      assert.throws(() => api.broken(() => {}), { code: "ERR_BLOOD_TRAP" })
      assert.throws(() => api.beside(0, raise("none")), { code: "Empty" })
    } else
      assert.throws(() => api.beside(0, raise("none")), {
        code: "ERR_BLOOD_CLOSED",
      })
  }
  const api = await load()
  assert.equal(caught(() => api.broken(raise("before"))).error, "before")
  assert.throws(() => api.beside(0, raise("none")), { code: "ERR_BLOOD_CLOSED" })
})

test("a failed call keeps its instances and frees its values", () => {
  for (const api of [native, web]) {
    const counter = new api.Counter(() => 1)
    const other = new api.Counter(() => 5)
    assert.equal(caught(() => new api.Counter(raise("new"))).error, "new")
    assert.equal(caught(() => counter.add(raise("add"))).error, "add")
    assert.equal(counter.count, 2)
    assert.equal(
      counter.add((n) => n * 2),
      6,
    )
    assert.equal(caught(() => counter.join(other, raise("join"))).error, "join")
    assert.equal(caught(() => counter.split(raise("split"))).error, "split")
    assert.equal(
      caught(() =>
        counter.split((n) => {
          if (n === 8) throw n
          return n
        }),
      ).error,
      8,
    )
    assert.equal(caught(() => api.Counter.ask(raise("ask"))).error, "ask")
    assert.equal(
      api.Counter.ask(() => 3),
      3,
    )
    assert.deepEqual(
      [counter.join(other, (a, b) => a + b), ...counter.split((n) => n)].map(({ count }) => count),
      [11, 11, 12, 13],
    )
    if (api === native)
      assert.throws(() => counter.add(() => counter.count), { code: "ERR_BLOOD_BUSY" })
    assert.equal(counter.count, api === native ? 12 : 11)
    counter.dispose()
    assert.throws(() => counter.add(raise("none")), { code: "ERR_BLOOD_DISPOSED" })

    const prices = new Map([
      ["tea", 3n],
      ["bread", 2n],
    ])
    const find = (thing) => {
      if (!prices.has(thing)) throw new RangeError(`No price for ${thing}.`)
      return prices.get(thing)
    }
    const ledger = new api.Ledger()
    ledger.add(["tea", "bread"], find)
    assert.throws(() => ledger.add(["tea", "milk"], find), { message: "No price for milk." })
    assert.equal(ledger.total, 5n)
  }
  const names = ["a".repeat(500), "b".repeat(1500)]
  assert.equal(
    native.heavy(names, (n) => n - 1),
    1504n,
  )
  const before = process.memoryUsage().rss
  for (let i = 0; i < 300; i++) assert.equal(caught(() => native.heavy(names, raise(i))).error, i)
  const grown = (process.memoryUsage().rss - before) / 2 ** 20
  // These calls used more than 600 megabytes together.
  assert.ok(grown < 200, `The memory grew by ${grown} megabytes.`)
})

test("an exception passes through a worker call", async () => {
  // A rejection can be a Promise itself, so keep it in an object.
  const rejected = (promise) =>
    promise.then(
      () => assert.fail("Nothing was thrown."),
      (error) => ({ error }),
    )
  const later = (value) => new Promise((resolve) => setImmediate(resolve, value))
  const refuse = (value) => new Promise((_, reject) => setImmediate(reject, value))
  const ignore = () => {}
  const { gather, load, Meter } = native
  for (const error of values) {
    assert.equal((await rejected(gather(["a"], raise(error)))).error, error)
    assert.equal((await rejected(load(["a"], raise(error), ignore))).error, error)
    assert.equal((await rejected(load(["a"], () => refuse(error), ignore))).error, error)
  }
  assert.deepEqual(await gather(["a", "b"], (name) => ({ id: 1, name })), [
    { id: 1, name: "a" },
    { id: 1, name: "b" },
  ])
  await assert.rejects(gather([], raise("none")), { code: "Empty" })
  await assert.rejects(
    gather(["a"], () => ({})),
    wrong,
  )
  await assert.rejects(load([], raise("none"), ignore), { code: "Empty" })
  await assert.rejects(
    load(["a"], () => later(1), ignore),
    wrong,
  )

  const closed = []
  const close = (name) => void closed.push(name)
  assert.deepEqual(await load(["a", "b"], (name) => later(name + 1), close), ["a1", "b1"])
  const half = load(["c", "d"], (name) => (name === "c" ? later(name) : refuse(name)), close)
  assert.equal((await rejected(half)).error, "d")
  assert.deepEqual(closed, ["a", "b", "c", "d"])
  const both = load(
    ["a"],
    () => refuse("read"),
    () => refuse("close"),
  )
  assert.equal((await rejected(both)).error, "read")
  const last = load(["a"], later, () => refuse("close"))
  assert.equal((await rejected(last)).error, "close")

  const meter = new Meter()
  assert.equal((await rejected(meter.add(raise("add")))).error, "add")
  assert.equal(await meter.add((n) => n * 5), 10)
  assert.equal(meter.count, 10)

  const controller = new AbortController()
  const waiting = load(
    ["a"],
    () => {
      setImmediate(() => controller.abort())
      return new Promise(ignore)
    },
    raise("suppressed"),
    controller.signal,
  )
  await assert.rejects(waiting, { code: "ERR_BLOOD_CANCELLED" })

  const worker = new Worker(
    `
    const { parentPort, workerData } = require("node:worker_threads")
    const { load, gather, braces } = require(workerData)
    load(["a"], () => new Promise(() => {}), () => {})
    load(["a"], () => Promise.reject(1), () => new Promise(() => {})).catch(() => {})
    gather(["a", "b"], (name) => {
      if (name === "b") braces(() => { parentPort.postMessage("ready"); for (;;); })
      return { id: 1 }
    })
  `,
    { eval: true, workerData: output.binary },
  )
  await new Promise((resolve, reject) => {
    worker.once("message", resolve)
    worker.once("error", reject)
  })
  await worker.terminate()
  assert.deepEqual(await gather(["a"], () => ({ id: 2 })), [{ id: 2, name: "none" }])
})

test("TypeScript sees the same callback with and without `fails E`", () => {
  const without = join(dir, "without.blood")
  const text = `namespace declared
pub struct Row { pub id: u32 }
pub fn read(names: Vec<str>, find: (str, u32) -> Row fails E) -> Vec<Row> fails E { [] }
`
  writeFileSync(without, text)
  const types = generateTypes({ entry: without })
  assert.match(
    types,
    /export declare function read\(names: string\[\], find: \(arg0: string, arg1: number\) => Row\): Row\[\]/,
  )
  writeFileSync(without, text.replaceAll(" fails E", ""))
  assert.equal(generateTypes({ entry: without }), types)
})

test("a clause that the bridge cannot use fails at its source line", () => {
  const name = "Write `fails E` behind this callback. Blood has no other name for its failures."
  const braces =
    "Put the error types of this function in braces. Only `fails E` of a callback has none."
  for (const [declaration, expected] of [
    ["fn f(step: u32 -> u32 fails Own) { }", name],
    ["fn f(step: u32 -> u32 fails { Own }) { }", name],
    ["fn f(step: u32 -> u32) fails E { }", braces],
    ["fn f(step: u32 -> u32 fails E) fails Own { }", braces],
    [
      "fn f(step: u32 -> u32 fails E) fails { Own, E, Own } { }",
      "Use public error types with Show in `fails`, each of them once.",
    ],
    [
      "fn f(step: u32 -> u32) fails { E } { }",
      "Use public error types with Show in `fails`, each of them once.",
    ],
    [
      "fn f(step: u32 -> u32 fails E) -> Result<u32, str> fails { Own, E } { }",
      "Use either a fails clause or a Result, not both.",
    ],
    ["fn f() fails { } { }", "Name a public error type with Show in `fails`."],
  ])
    assert.throws(
      () =>
        parseModule(
          `namespace bad\n@derive(Show)\npub enum Own { Empty }\npub ${declaration}`,
          "bad.blood",
        ),
      ({ message }) => {
        assert.match(message, /^bad\.blood:4:\d+: /)
        assert.equal(message.replace(/^bad\.blood:4:\d+: /, ""), expected, declaration)
        return true
      },
    )
})
