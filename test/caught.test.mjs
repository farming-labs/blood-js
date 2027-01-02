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

const dir = mkdtempSync(join(tmpdir(), "blood-js-caught-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
// A Blood type, and values that arrive unchanged.
const contents = {
  Nothing: ["()", [undefined]],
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
pub enum Own { Empty }

${Object.entries(contents)
  .map(
    ([name, [type]]) =>
      `pub fn ask${name}(reply: () -> Result<${type}, str>) -> Result<${type}, str> { reply() }`,
  )
  .join("\n")}

pub fn message(run: () -> std.Result<str, str>) -> Option<str> {
    match run() { .Ok(_) => .None, .Err(text) => .Some(text) }
}
pub fn swap(move row: Row, change: (move Row, u32) -> Result<Row, str>) -> str {
    match change(move row, 5) { .Ok(next) => next.name.clone(), .Err(text) => text }
}
pub fn failures(n: u32, run: u32 -> Result<Row, str>) -> u32 {
    let failed = 0u32
    for i in 0u32..n { if run(i) is .Err(_) { failed += 1 } }
    failed
}
/// @js types=u32 name=keepNumbers
/// @js types=Row name=keepRows
pub fn keep<T: Clone>(items: Vec<T>, change: T -> Result<T, str>) -> Vec<T> {
    let out = Vec.new<T>()
    for item in items { if change(item) is .Ok(next) { out.push(next) } }
    out
}
pub fn retry(times: u32 = 3, run: u32 -> Result<u32, str>) -> Result<u32, str> requires times > 0 {
    let last = ""
    for i in 0u32..times {
        match run(i) { .Ok(n) => { return .Ok(n) }, .Err(text) => { last = text } }
    }
    .Err(last)
}
/// Each callback has its own way to fail.
pub fn three(a: () -> Result<u32, str>, b: str -> u32 fails E, c: u32 -> u32) -> u32 fails { Own, E } {
    let n = match a() { .Ok(n) => n, .Err(text) => b(text)? }
    if n == 0 { fail .Empty }
    c(n)
}
pub fn late(log: str -> Result<(), str>, step: () -> () fails E) fails E {
    defer { let _ = log("last") }
    let _ = log("first")
    step()?
}

/// @js portable
pub struct Meter { priv n: u32, priv last: str }
pub fn Meter.new() -> Meter { Meter { n: 0, last: "" } }
pub fn Meter.read(meter: Meter) -> (u32, str) { (meter.n, meter.last.clone()) }
/// @js async
pub fn Meter.add(mut meter: Meter, times: u32, step: u32 -> Result<u32, str>) {
    for i in 0u32..times { match step(i) { .Ok(n) => meter.n += n, .Err(text) => { meter.last = text } } }
}
/// @js await
pub fn Meter.wait(mut meter: Meter, times: u32, step: u32 -> Result<u32, str>) {
    for i in 0u32..times { match step(i) { .Ok(n) => meter.n += n, .Err(text) => { meter.last = text } } }
}
/// @js await
pub fn load(items: Vec<str>, read: str -> Result<Row, str>, log: str -> () fails E) -> Vec<Row> fails E {
    let out = Vec.new<Row>()
    for item in items { match read(item) { .Ok(row) => out.push(row), .Err(text) => log(text)? } }
    out
}
`
const entry = join(dir, "caught.blood")
writeFileSync(entry, source)
let native, web, output
before(async () => {
  output = build({ entry, outDir: join(dir, "native") })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source.replace(/\/\/\/ @js portable\n[^]*$/, ""))
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web") })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  web = await instantiate(readFileSync(wasm.binary))
})

const raise = (error) => () => {
  throw error
}
const unknown = "The callback threw a value without a message."
// Node returns a Buffer for bytes.
const plain = (value) => (Buffer.isBuffer(value) ? new Uint8Array(value) : value)

test("a callback with any kind of result gives Blood a value or a message", () => {
  for (const api of [native, web]) {
    for (const [name, [, samples]] of Object.entries(contents)) {
      const ask = api["ask" + name]
      for (const value of samples) assert.deepEqual(plain(ask(() => value)), value, name)
      const wrong = { code: "ERR_BLOOD_RESULT", message: "no " + name }
      assert.throws(() => ask(raise(new Error("no " + name))), wrong, name)
      // JavaScript can return anything for `()`, and every value is a correct JSValue.
      if (name !== "Any" && name !== "Nothing")
        assert.throws(
          () => ask(() => Symbol()),
          { code: "ERR_BLOOD_RESULT", message: /^Pass .+ for argument `callback result`\.$/ },
          name,
        )
    }
  }
})

test("every thrown value has a message", () => {
  const { proxy, revoke } = Proxy.revocable({}, {})
  revoke()
  class Late extends Error {
    get message() {
      return "late"
    }
  }
  const values = [
    [new RangeError("a"), "a"],
    [new Error(""), ""],
    [new Error("ሰላም\0\ud800"), "ሰላም\0�"],
    [new Error("long ".repeat(1e5)), "long ".repeat(1e5)],
    [new DOMException("dom", "AbortError"), "dom"],
    [new Late(), "late"],
    [Object.freeze({ message: "object" }), "object"],
    [Object.assign(() => {}, { message: "function" }), "function"],
    ["text", "text"],
    ["", ""],
    [5, "5"],
    [-0, "0"],
    [7n, "7"],
    [undefined, "undefined"],
    [null, "null"],
    [false, "false"],
    [["a", "b"], "a,b"],
    [{ message: 5 }, "[object Object]"],
    [{ message: 5, toString: () => "own" }, "own"],
    [Symbol("s"), unknown],
    [Object.create(null), unknown],
    [proxy, unknown],
    [{ toString: raise(1) }, unknown],
    [
      {
        get message() {
          throw 1
        },
      },
      unknown,
    ],
  ]
  for (const api of [native, web]) {
    for (const [value, expected] of values) assert.equal(api.message(raise(value)), expected)
    assert.equal(
      api.message(() => "fine"),
      null,
    )
    assert.match(
      api.message(() =>
        (function deep() {
          return 1 + deep()
        })(),
      ),
      /^Maximum call stack size exceeded/,
    )
    // A getter of the reply can throw too.
    const reply = {
      id: 1,
      get name() {
        throw new Error("getter")
      },
    }
    assert.throws(() => api.askLine(() => reply), { message: "getter" })
    // The callback has no receiver.
    assert.equal(
      api.message(function () {
        throw this
      }),
      "undefined",
    )
  }
})

test("Blood goes on after a failure", () => {
  for (const api of [native, web]) {
    const row = { id: 1, name: "a" }
    assert.equal(
      api.swap(row, ({ name }, n) => ({ id: n, name: name + n })),
      "a5",
    )
    assert.equal(api.swap(row, raise("swap")), "swap")
    assert.deepEqual(
      api.keepNumbers(Uint32Array.of(1, 2, 3), (n) => (n === 2 ? raise(n)() : n * 2)),
      Uint32Array.of(2, 6),
    )
    assert.deepEqual(
      api.keepRows([row, { id: 2 }], ({ id }) => (id === 1 ? raise(id)() : { id })),
      [{ id: 2, name: "none" }],
    )
    const tries = []
    const attempt = (n) => {
      tries.push(n)
      if (n < 2) throw new Error("try " + n)
      return n
    }
    assert.equal(api.retry(undefined, attempt), 2)
    assert.throws(() => api.retry(2, attempt), { code: "ERR_BLOOD_RESULT", message: "try 1" })
    assert.throws(() => api.retry(0, attempt), { code: "ERR_BLOOD_REQUIRES" })
    assert.deepEqual(tries, [0, 1, 2, 0, 1])

    const same = (n) => n
    assert.equal(
      api.three(() => 4, raise("b"), same),
      4,
    )
    assert.equal(
      api.three(raise("four"), (text) => text.length, same),
      4,
    )
    assert.throws(() => api.three(raise(""), (text) => text.length, same), { code: "Empty" })
    const error = new Error("b")
    assert.throws(
      () => api.three(raise("a"), raise(error), same),
      (thrown) => thrown === error,
    )
    const seen = []
    const log = (text) => {
      seen.push(text)
      throw text
    }
    api.late(log, () => {})
    assert.throws(
      () => api.late(log, raise(error)),
      (thrown) => thrown === error,
    )
    assert.deepEqual(seen, ["first", "last", "first", "last"])

    const prices = new Map([["tea", 3n]])
    const ledger = new api.Ledger()
    const find = (thing) => {
      if (!prices.has(thing)) throw new RangeError(`No price for ${thing}.`)
      return prices.get(thing)
    }
    assert.deepEqual(ledger.add_known(["tea", "milk", "tea", "salt"], find), [
      "No price for milk.",
      "No price for salt.",
    ])
    assert.equal(ledger.total, 6n)
  }
  // The callbacks of an inner call only concern that call.
  const inner = () => native.message(() => native.message(raise("deep")) + "er")
  assert.equal(inner(), null)
  assert.equal(
    native.message(() => native.askText(raise("deep"))),
    "deep",
  )
  // A callback without a `Result` still stops Blood, also after another one has failed.
  for (const first of [() => 1, raise("one")])
    assert.throws(
      () => native.three(first, () => 1, raise("stop")),
      (thrown) => thrown === "stop",
    )
})

test("many failures in one call keep no memory", () => {
  const run = (n) => raise({ message: "x", data: Array(1000).fill(n) })()
  const before = process.memoryUsage().rss
  assert.equal(native.failures(60_000, run), 60_000)
  const grown = (process.memoryUsage().rss - before) / 2 ** 20
  // These values used more than 400 megabytes together.
  assert.ok(grown < 200, `The memory grew by ${grown} megabytes.`)
})

test("a worker gets the message from the JavaScript thread", async () => {
  const later = (value) => new Promise((resolve) => setImmediate(resolve, value))
  const refuse = (value) => new Promise((_, reject) => setImmediate(reject, value))
  const { Meter, load } = native
  const meter = new Meter()
  await meter.add(3, (n) => (n === 1 ? raise(new Error("one"))() : n + 1))
  assert.deepEqual(meter.read(), [4, "one"])
  await meter.add(1, () => "wrong")
  assert.deepEqual(meter.read(), [4, "Pass a number for argument `callback result`."])
  await meter.wait(3, (n) => (n === 2 ? refuse(new Error("two")) : later(n)))
  assert.deepEqual(meter.read(), [5, "two"])
  for (const [value, expected] of [
    [undefined, "undefined"],
    [Symbol("s"), unknown],
    ["text", "text"],
    [Promise.resolve(1), "[object Promise]"],
  ]) {
    await meter.wait(1, () => refuse(value))
    assert.equal(meter.read()[1], expected)
  }
  await meter.wait(1, () => later("wrong"))
  assert.equal(meter.read()[1], "Pass a number for argument `callback result`.")

  const names = ["a", "b", "c"]
  const read = (name) => (name === "b" ? refuse(new Error("no " + name)) : later({ id: 1, name }))
  const seen = []
  assert.deepEqual(await load(names, read, (text) => void seen.push(text)), [
    { id: 1, name: "a" },
    { id: 1, name: "c" },
  ])
  assert.deepEqual(seen, ["no b"])
  const error = new Error("log")
  await assert.rejects(load(names, read, raise(error)), (thrown) => thrown === error)
  const cycle = load(
    ["a"],
    () => cycle,
    (text) => void seen.push(text),
  )
  assert.deepEqual(await cycle, [])
  assert.match(seen[1], /^The callback returned its own Blood call\./)
})

test("an aborted call ends on its own and keeps its instances", async () => {
  const idle = async (meter) => {
    for (;;) {
      try {
        return meter.read()
      } catch (error) {
        assert.equal(error.code, "ERR_BLOOD_BUSY")
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
  }
  const waiting = () => new Promise(() => {})
  for (const [name, answer] of [
    ["add", () => 1],
    ["add", raise("late")],
    ["wait", () => 1],
    ["wait", raise("late")],
    ["wait", waiting],
  ]) {
    const meter = new native.Meter()
    const controller = new AbortController()
    const calls = []
    const call = meter[name](
      4,
      (n) => {
        calls.push(n)
        if (n === 0) return 7
        if (answer === waiting) setImmediate(() => controller.abort())
        else controller.abort()
        return answer()
      },
      controller.signal,
    )
    await assert.rejects(call, { code: "ERR_BLOOD_CANCELLED" })
    assert.deepEqual(await idle(meter), [7, "The call was aborted."])
    assert.deepEqual(calls, [0, 1])
    await meter[name](1, () => 1)
    assert.equal(meter.read()[0], 8)
  }

  const worker = new Worker(
    `
    const { parentPort, workerData } = require("node:worker_threads")
    const { Meter, message } = require(workerData)
    new Meter().wait(1000, () => new Promise(() => {}))
    new Meter().wait(1000, () => Promise.reject(1))
    new Meter().add(1000, () => message(() => { parentPort.postMessage("ready"); for (;;); }))
  `,
    { eval: true, workerData: output.binary },
  )
  await new Promise((resolve, reject) => {
    worker.once("message", resolve)
    worker.once("error", reject)
  })
  await worker.terminate()
  assert.equal(native.message(raise("still works")), "still works")
})

test("TypeScript only sees the value of the Result", () => {
  const file = join(dir, "declared.blood")
  const text = `namespace declared
pub struct Row { pub id: u32 }
pub fn read(names: Vec<str>, find: (str, u32) -> Result<Row, str>) -> Vec<Row> { [] }
/// @js await
pub fn run(step: () -> Result<(), str>) { }
`
  writeFileSync(file, text)
  const types = generateTypes({ entry: file })
  assert.match(
    types,
    /export declare function read\(names: string\[\], find: \(arg0: string, arg1: number\) => Row\): Row\[\]/,
  )
  writeFileSync(file, text.replace(/Result<(.+?), str>/g, "$1"))
  assert.equal(generateTypes({ entry: file }), types)
})

test("a Result that JavaScript cannot give fails at its source line", () => {
  const error = "Use `str` as the error of this Result. It gets the message of the exception."
  for (const [declaration, expected] of [
    ["fn f(step: u32 -> Result<u32, Own>) { }", error],
    ["fn f(step: u32 -> Result<u32, Vec<str>>) { }", error],
    ["fn f(step: u32 -> Result<u32>) { }", "Expected ','. Found >."],
    [
      "fn f(step: u32 -> Result<u32, str> fails E) fails E { }",
      "Remove `fails E`. This Result already gets what the callback throws.",
    ],
    [
      "fn f(step: u32 -> Result<Dial, str>) { }",
      "'Dial' is a class. Pass an instance as a parameter of its own, alone or in an Option. Only a result can contain instances.",
    ],
  ])
    assert.throws(
      () =>
        parseModule(
          `namespace bad\n@derive(Show)\npub enum Own { Empty }\n/// @js class\npub struct Dial { priv n: u32 }\npub fn Dial.new() -> Dial { Dial { n: 0 } }\npub ${declaration}`,
          "bad.blood",
        ),
      ({ message }) => {
        assert.match(message, /^bad\.blood:7:\d+: /)
        assert.equal(message.replace(/^bad\.blood:7:\d+: /, ""), expected, declaration)
        return true
      },
    )
})
