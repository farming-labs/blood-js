import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-boxes-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
// A Blood type without its box, and values that arrive unchanged.
const contents = {
  number: ["f64", [1.5, -0]],
  whole: ["u32", [0, 4294967295]],
  big: ["i64", [-(2n ** 63n), 7n]],
  flag: ["bool", [true, false]],
  text: ["str", ["", "ሰላም\0", "a".repeat(200)]],
  bytes: ["Vec<u8>", [Buffer.of(), Buffer.of(1, 2)]],
  floats: ["Vec<f64>", [new Float64Array(), Float64Array.of(1.5, -2)]],
  words: ["Vec<str>", [[], ["a", "海"]]],
  color: ["Color", ["Red", "Green"]],
  volume: ["Volume", [0, 0.25]],
  date: ["JSDate", [new Date(-5)]],
  pair: ["(u32, str)", [[3, "b"]]],
  rows: ["Vec<Vec<Row>>", [[[{ id: 1, name: "a" }], []]]],
  lookup: ["Map<str, Row>", [{ b: { id: 1, name: "" } }, {}]],
  unique: ["Set<str>", [new Set(["b", "a"])]],
  sorted: ["std.BTreeMap<str, u64>", [{ a: 1n, b: 2n }]],
  row: ["Row", [{ id: 9, name: "x" }]],
  event: ["Event", [{ tag: "Idle" }, { tag: "Sent", value: { id: 1, name: "n" } }]],
  node: ["Node", [{ value: 1, next: { value: 2, next: null } }]],
}
const types = Object.entries(contents).map(([name, [type]]) => [name, type])
const source =
  `namespace boxes

/// @js date
pub struct JSDate { pub milliseconds: i64 }
/// @js opaque
pub struct JSValue { pub slot: u64 }
/// @js reference
pub struct JSReference { pub slot: u64 }
/// @js latin1
pub struct Latin1String { pub bytes: Vec<u8> }
/// @js utf16
pub struct UTF16String { pub units: Vec<u16> }
/// @js arraybuffer
pub struct ArrayBuffer { pub bytes: Vec<u8> }
pub enum Color { Red, Green }
pub type Volume = f64 where self >= 0.0 && self <= 1.0
pub struct Row { pub id: u32, pub name: str }
pub enum Event { Idle, Sent(Box<Row>), Moved { from: Box<u32>, to: Box<Box<u32>> } }
/// A chain of values.
pub struct Node {
    pub value: u32,
    /// The rest of the chain.
    pub next: Option<Box<Node>> = .None,
}
pub enum Expr { Num(f64), Add(Box<Expr>, Box<Expr>), Neg { of: Box<Expr> }, All(Vec<Box<Expr>>) }
/// @js tag=type
pub enum Shape { Empty, Group { left: Box<Shape>, right: Option<Box<Shape>> }, Dot { x: Box<f64> } }
/// @js union
pub enum Input { Text(Box<str>), Count(Box<u32>), List(Box<Vec<Box<Input>>>), Off }
pub struct Options { pub title: Box<str> = Box.new("untitled"), pub width: Box<u32> }
pub struct Everything {
${types
  .map(
    ([name, type]) => `    pub ${name}: Box<${type}>,
    pub maybe_${name}: Option<Box<${type}>>,
    pub null_${name}: Box<Option<${type}>>,`,
  )
  .join("\n")}
}

${types
  .map(
    ([name, type]) => `pub fn ${name}(value: Box<${type}>) -> Box<${type}> { value.clone() }
pub fn maybe_${name}(value: Option<Box<${type}>>) -> Option<Box<${type}>> { value.clone() }
pub fn null_${name}(value: Box<Option<${type}>>) -> Box<Option<${type}>> { value.clone() }
pub fn twice_${name}(value: Box<Box<${type}>>) -> Box<Box<${type}>> { value.clone() }
pub fn list_${name}(value: Vec<Box<${type}>>) -> Vec<Box<${type}>> { value.clone() }`,
  )
  .join("\n")}
pub fn everything(value: Everything) -> Everything { value.clone() }
pub fn expr(value: Expr) -> Expr { value.clone() }
pub fn compute(value: Box<Expr>) -> Box<f64> {
    Box.new(match value.view() {
        .Num(n) => n,
        .Add(a, b) => compute(a).get() + compute(b).get(),
        .Neg { of } => 0.0 - compute(of).get(),
        .All(list) => {
            let total = 0.0
            for item in list { total += compute(item).get() }
            total
        },
    })
}
pub fn shape(value: Shape) -> Shape { value.clone() }
pub fn input(value: Box<Input>) -> Box<Input> { value.clone() }
pub fn title(options: Options, suffix: Box<str> = Box.new("!")) -> Box<str> {
    Box.new("\${options.title.view()}\${suffix.view()} \${options.width.get()}")
}
pub fn label(mark: Option<Box<str>> = .None, count: Box<u32> = Box.new(1)) -> str {
    if mark is .Some(text) { "\${text.view()}\${count.get()}" } else { "\${count.get()}" }
}
pub fn count(n: u32) -> Option<Box<Node>> {
    let chain: Option<Box<Node>> = .None
    let i = n
    while i > 0u32 {
        chain = .Some(Box.new(Node { value: i, next: move chain }))
        i -= 1u32
    }
    chain
}
pub fn depth(node: Box<Node>) -> u32 {
    if node.view().next is .Some(next) { depth(next) + 1 } else { 1 }
}
pub fn same(value: Box<JSValue>) -> Box<JSValue> { value.clone() }
pub fn json(value: Box<std.json.Value>) -> Box<std.json.Value> { value.clone() }
pub fn latin(value: Box<Latin1String>) -> Box<Latin1String> { value.clone() }
pub fn wide(value: Box<UTF16String>) -> Box<UTF16String> { value.clone() }
pub fn buffer(value: Box<ArrayBuffer>) -> Box<ArrayBuffer> { value.clone() }
pub fn keep(value: std.Box<JSReference>) -> Vec<std.Box<JSReference>> { [value.clone()] }
/// @js types=Box<Row>
/// @js types=Box<u32> name=lastNumber
pub fn last<T: std.Clone>(values: Vec<T>) -> Option<T> {
    if values.len() == 0u64 { .None } else { .Some(values[values.len() - 1u64].clone()) }
}
/// @js error
@derive(Show)
pub enum Fault { Empty, Broken(Box<str>), Far { at: Box<u32>, rows: Option<Box<Vec<u32>>> } }
pub fn check(n: u32) -> Box<str> fails { Fault } {
    if n == 0u32 { fail .Empty }
    if n == 1u32 { fail .Broken(Box.new("one")) }
    if n == 2u32 { fail .Far { at: Box.new(2), rows: .Some(Box.new([1u32, 2u32].to_vec())) } }
    Box.new("fine")
}
pub fn parse(text: str) -> Result<Box<Node>, str> {
    if text.len() == 0u64 { return .Err("Expected text.") }
    .Ok(Box.new(Node { value: text.len().to_u32() }))
}
// Blood holds memory of its own while the host converts the values.
pub fn visit(
    value: Box<Node>,
    change: (Box<Node>, Box<str>, Box<u32>) -> Option<Box<Node>>,
) -> Option<Box<Node>> {
    let text = Box.new("text ".repeat(20))
    change(value, text, Box.new(value.view().value))
}
pub fn convert(number: Box<f64> -> Box<f64>, text: str -> Box<str>, bytes: Box<Vec<u8>> -> Box<Vec<u8>>) -> str {
    let n = number(Box.new(1.5))
    let t = text("a")
    let b = bytes(Box.new([1u8, 2u8].to_vec()))
    "\${n.get()} \${t.view()} \${b.view().len()}"
}
/// @js async
pub fn later(value: Box<Node>, times: Box<u32>) -> Box<Vec<Node>> {
    let out = Vec.new<Node>()
    for i in 0u32..times.get() { out.push(value.get()) }
    Box.new(out)
}
/// @js await
pub fn wait(value: Box<u32>, answer: Box<u32> -> Box<str>) -> Box<str> { answer(value) }

pub struct Counter { total: u32, tags: Vec<str> }
pub fn Counter.new(total: Box<u32>) -> Counter { Counter { total: total.get(), tags: ["a"] } }
/// @js get
pub fn Counter.total(counter: Counter) -> Box<u32> { Box.new(counter.total) }
/// @js set name=total
pub fn Counter.set_total(mut counter: Counter, value: Box<u32>) { counter.total = value.get() }
/// @js iterator
pub fn Counter.next(mut counter: Counter) -> Option<Box<Row>> {
    if counter.total == 0u32 { return .None }
    counter.total -= 1u32
    .Some(Box.new(Row { id: counter.total, name: counter.tags[0].clone() }))
}
pub struct Found { pub counter: Counter, pub name: Box<str>, pub next: Option<Box<Found>> }
pub fn find(n: u32) -> Option<Box<Found>> {
    if n == 0u32 { return .None }
    .Some(Box.new(Found { counter: Counter.new(Box.new(n)), name: Box.new("n$n"), next: find(n - 1u32) }))
}
pub struct Pack { pub items: Box<Vec<Box<Found>>>, pub first: Option<Counter> }
pub fn pack(n: u32) -> Box<Pack> {
    let items = Vec.new<Box<Found>>()
    for i in 1u32..n + 1u32 { if move find(i) is .Some(found) { items.push(move found) } }
    Box.new(Pack { items: Box.new(move items), first: .Some(Counter.new(Box.new(n))) })
}
` +
  readFileSync(new URL("../examples/causes.blood", import.meta.url), "utf8").replace(
    /^namespace \w+\s*/,
    "",
  )
const entry = join(dir, "boxes.blood")
writeFileSync(entry, source)
let native, web, output, load
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  // A browser has no worker pool.
  const sync = source.replace(/^\/\/\/ @js async\n/gm, "").replace(/^\/\/\/ @js await\n.*\n/m, "")
  writeFileSync(webEntry, sync)
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  load = () => instantiate(readFileSync(wasm.binary))
  web = await load()
})

// Blood returns plain typed arrays in WebAssembly and a Buffer for bytes in Node.
function plain(value) {
  if (ArrayBuffer.isView(value)) return [value.constructor.name === "Buffer", ...value].slice(1)
  if (value instanceof Date || value instanceof Set) return value
  if (Array.isArray(value)) return value.map(plain)
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]))
  return value
}

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " passes every kind of value through a box", () => {
    for (const [name, [, values]] of Object.entries(contents)) {
      const call = (prefix, value) => plain(api()[prefix + name](value))
      for (const value of values) {
        for (const prefix of ["", "maybe_", "null_", "twice_"])
          assert.deepEqual(call(prefix, value), plain(value), prefix + name)
        assert.deepEqual(call("list_", [value, value]), [plain(value), plain(value)])
      }
      assert.equal(call("maybe_", null), null)
      assert.equal(call("null_", null), null)
      assert.deepEqual(call("list_", []), [])
      for (const prefix of ["", "twice_"])
        assert.throws(() => call(prefix, null), { code: "ERR_INVALID_ARG_TYPE" }, prefix + name)
      for (const prefix of ["", "maybe_", "null_", "twice_"])
        assert.throws(() => call(prefix, Symbol()), { code: "ERR_INVALID_ARG_TYPE" })
    }
  })

  test(runtime + " passes boxes in the fields of a struct", () => {
    const given = {}
    for (const [name, [, values]] of Object.entries(contents)) {
      given[name] = values[0]
      given["maybe_" + name] = values.at(-1)
      given["null_" + name] = null
    }
    assert.deepEqual(plain(api().everything(given)), plain(given))
    for (const name of Object.keys(contents)) {
      given["maybe_" + name] = null
      given["null_" + name] = given[name]
    }
    assert.deepEqual(plain(api().everything(given)), plain(given))
    assert.throws(() => api().everything({ ...given, rows: [[], [{ id: 1, name: 2 }]] }), {
      message: "Pass a string for argument `value.rows.1.0.name`.",
    })
    assert.throws(() => api().everything({ ...given, maybe_volume: 2 }), {
      name: "RangeError",
      message:
        "Pass a valid Volume (`self >= 0.0 && self <= 1.0`) for argument `value.maybe_volume`.",
    })
  })

  test(runtime + " passes enums with boxes", () => {
    const { compute, expr, input, shape } = api()
    const number = (value) => ({ tag: "Num", value })
    const sum = { tag: "Add", value: [number(1), { tag: "Neg", value: { of: number(3) } }] }
    const all = { tag: "All", value: [sum, number(5)] }
    for (const value of [number(4), sum, all]) assert.deepEqual(expr(value), value)
    assert.equal(compute(all), 3)
    assert.throws(() => compute({ tag: "Add", value: [number(1), { tag: "Neg", value: {} }] }), {
      code: "ERR_INVALID_ARG_TYPE",
      message: /`value\.value\.1\.value\.of`/,
    })
    for (const value of [
      { type: "Empty" },
      { type: "Dot", x: 2.5 },
      { type: "Group", left: { type: "Empty" }, right: null },
      { type: "Group", left: { type: "Dot", x: 1 }, right: { type: "Empty" } },
    ])
      assert.deepEqual(shape(value), value)
    for (const value of ["a", 3, null, ["a", [4, null]]]) assert.deepEqual(input(value), value)
    assert.throws(() => input(true), { code: "ERR_INVALID_ARG_TYPE" })
    assert.deepEqual(api().event({ tag: "Moved", value: { from: 1, to: 2 } }), {
      tag: "Moved",
      value: { from: 1, to: 2 },
    })
  })

  test(runtime + " fills in boxed defaults", () => {
    const { label, title } = api()
    assert.equal(title({ width: 3 }), "untitled! 3")
    assert.equal(title({ title: "a", width: 3 }, "?"), "a? 3")
    assert.equal(title({ title: undefined, width: 3 }, undefined), "untitled! 3")
    assert.throws(() => title({ title: null, width: 3 }), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(label(), "1")
    assert.equal(label(undefined, 3), "3")
    assert.equal(label(null, 3), "3")
    assert.equal(label("n"), "n1")
  })

  test(runtime + " keeps JavaScript values, generics and errors", () => {
    const { buffer, check, json, keep, last, lastNumber, latin, parse, same, wide } = api()
    const value = {}
    assert.equal(same(value), value)
    assert.deepEqual(json({ a: [1, null, "x"] }), { a: [1, null, "x"] })
    assert.equal(latin("é\0"), "é\0")
    assert.equal(wide("a\ud800"), "a\ud800")
    assert.deepEqual(buffer(Uint8Array.of(1, 2).buffer), Uint8Array.of(1, 2).buffer)
    const handle = api().createReference(value)
    assert.equal(api().getReference(keep(handle)[0]), value)
    api().disposeReference(handle)
    assert.deepEqual(last([{ id: 1, name: "a" }]), { id: 1, name: "a" })
    assert.equal(last([]), null)
    assert.equal(lastNumber([1, 2]), 2)
    assert.equal(check(3), "fine")
    assert.throws(() => check(0), { code: "Empty", message: "Fault.Empty" })
    assert.throws(() => check(1), { code: "Broken", value: "one" })
    assert.throws(() => check(2), { code: "Far", value: { at: 2, rows: Uint32Array.of(1, 2) } })
    assert.deepEqual(parse("abc"), { value: 3, next: null })
    assert.throws(() => parse(""), { message: "Expected text." })
  })

  test(runtime + " counts the levels of a boxed chain", () => {
    const { count, depth } = api()
    const chain = (n) => {
      let node = null
      for (let i = n; i; i--) node = { value: i, next: node }
      return node
    }
    assert.equal(count(0), null)
    assert.deepEqual(count(3), chain(3))
    assert.equal(depth(chain(512)), 512)
    assert.throws(() => depth(chain(513)), {
      code: "ERR_OUT_OF_RANGE",
      message: "Pass a value with at most 512 levels for argument `node`.",
    })
    const loop = { value: 1 }
    loop.next = loop
    assert.throws(() => depth(loop), { code: "ERR_OUT_OF_RANGE" })
    assert.deepEqual(count(512), chain(512))
    for (const n of [513, 20000]) assert.throws(() => count(n), { code: "ERR_BLOOD_RESULT" })
  })

  test(runtime + " passes boxes through callbacks", () => {
    const { convert, visit } = api()
    const node = { value: 7, next: { value: 8, next: null } }
    const seen = []
    const swap = (...args) => (seen.push(args), { value: 1, next: args[0] })
    assert.deepEqual(visit(node, swap), { value: 1, next: node })
    assert.deepEqual(seen, [[node, "text ".repeat(20), 7]])
    assert.equal(
      visit(node, () => null),
      null,
    )
    assert.equal(
      convert(
        (n) => n * 2,
        (text) => text + "b",
        (bytes) => bytes.slice(1),
      ),
      "3.0 ab 1",
    )
  })

  test(runtime + " refuses a wrong callback result", async () => {
    const { visit } = runtime === "native" ? native : await load()
    assert.throws(() => visit({ value: 1 }, () => ({ value: 1, next: { value: "x" } })), {
      message: "Pass a number for argument `callback result.next.value`.",
    })
  })

  test(runtime + " returns instances from boxes", () => {
    const { Counter, find, pack } = api()
    const counter = new Counter(2)
    assert.equal(counter.total, 2)
    counter.total = 3
    assert.deepEqual(
      Array.from(counter, (row) => row.id),
      [2, 1, 0],
    )
    assert.equal(find(0), null)
    const found = find(2)
    assert.deepEqual(
      [found.name, found.next.name, found.next.next, found.counter.total],
      ["n2", "n1", null, 2],
    )
    assert.ok(found.next.counter instanceof Counter)
    found.counter.dispose()
    assert.equal(found.next.counter.total, 1)
    const { first, items } = pack(3)
    assert.equal(first.total, 3)
    assert.deepEqual(
      items.map((item) => [item.name, item.counter.total, item.next?.name]),
      [
        ["n1", 1, undefined],
        ["n2", 2, "n1"],
        ["n3", 3, "n2"],
      ],
    )
  })

  test(runtime + " runs the documented example", () => {
    const { explain, trace } = api()
    const line = "Cannot start: No configuration"
    const failure = { message: "Cannot start", cause: { message: "No configuration" } }
    assert.equal(explain(failure), line)
    assert.deepEqual(trace(line), {
      message: "Cannot start",
      cause: { message: "No configuration", cause: null },
    })
  })
}

test("workers take and return boxes", async () => {
  const { later, wait } = native
  const node = { value: 1, next: { value: 2, next: null } }
  const pending = later(node, 2)
  node.value = 9
  assert.deepEqual(await pending, Array(2).fill({ value: 1, next: { value: 2, next: null } }))
  await assert.rejects(async () => later({ value: -1 }, 1), { code: "ERR_OUT_OF_RANGE" })
  assert.equal(await wait(20, async (n) => "n" + n), "n20")
  const calls = Array.from({ length: 200 }, (_, i) => wait(i, async (n) => String(n)))
  assert.deepEqual(
    await Promise.all(calls),
    calls.map((_, i) => String(i)),
  )
})

test("declarations contain no box", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  assert.doesNotMatch(types, /box/i)
  for (const text of [
    "/**\n * A chain of values.\n */\nexport interface Node {\n  value: number\n  /**\n   * The rest of the chain.\n   */\n  next?: Node | null | undefined\n}\n",
    "export interface $Node {\n  value: number\n  /**\n   * The rest of the chain.\n   */\n  next: $Node | null\n}\n",
    'export type Expr = { tag: "Num"; value: number } | { tag: "Add"; value: [Expr, Expr] } | { tag: "Neg"; value: { of: Expr } } | { tag: "All"; value: Expr[] }\n',
    'export type Shape = { type: "Empty" } | { type: "Group"; left: Shape; right: Shape | null } | { type: "Dot"; x: number }\n',
    "export type Input = string | number | Input[] | null\n",
    "export declare function twice_bytes(value: globalThis.Uint8Array): globalThis.Uint8Array\n",
    "export declare function null_words(value: string[] | null): string[] | null\n",
    "export declare function count(n: number): $Node | null\n",
  ])
    assert.ok(types.includes(text), text)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Counter, compute, count, later, pack, type Expr, type Node } from "./native/index.js"
import { instantiate } from "./web/index.js"
const one: Expr = { tag: "Num", value: 1 }
const sum: number = compute({ tag: "Add", value: [one, one] })
const chain: Node = { value: sum, next: { value: 2 } }
const length: number | undefined = count(3)?.next?.value
const all: Promise<readonly { value: number }[]> = later(chain, 2)
const counters: Counter[] = pack(2).items.map((item) => item.counter)
console.log(length, all, counters)
const api = await instantiate(new ArrayBuffer(0))
const first: number = api.compute(one)
// @ts-expect-error
compute({ tag: "Add", value: [one] })
// @ts-expect-error
compute(null)
// @ts-expect-error
api.title({ width: null }, first)
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("mistakes with a box fail at their source line", () => {
  for (const [text, line, message] of [
    ["pub fn f() -> Box<()> { }", 2, "Put a value into this Box."],
    [
      "pub fn f(a: Box<[u8]>) { }",
      2,
      "Use Vec<u8> for owned data. A borrowed [u8] result needs a matching input slice.",
    ],
    ["pub fn f(a: Option<Box<Option<u8>>>) { }", 2, /^Use Option<T> with a scalar/],
    ["pub fn f(a: Option<Box<std.json.Value>>) { }", 2, /^Use Option<T> with a scalar/],
    [
      "/// @js union\npub enum U { A(u8), B }\npub fn f(a: Option<Box<U>>) { }",
      4,
      "Remove Option from this untagged union. Use an empty variant for null.",
    ],
    [
      "/// @js union\npub enum U { A(Box<u8>), B(Box<Box<u16>>) }\npub fn f(a: U) { }",
      3,
      /^Use a distinct JavaScript type for 'U\.B' in this union\./,
    ],
    [
      "pub struct N { pub next: Box<N> }\npub fn f(a: N) { }",
      2,
      "Recursive type 'N' has no end. Put it in an Option, a collection or one of several variants.",
    ],
    [
      "pub struct C { n: u8 }\npub fn C.new() -> C { C { n: 1 } }\npub fn f() -> Box<C> { Box.new(C.new()) }",
      4,
      "Return 'C' without its Box. JavaScript only holds a handle for an instance.",
    ],
    [
      "pub struct C { n: u8 }\npub fn C.new() -> C { C { n: 1 } }\npub fn f(a: Box<C>) { }",
      4,
      /^'C' is a class\. Pass an instance as a parameter of its own/,
    ],
    ["pub fn f(a: Set<Box<u8>>) { }", 2, "Use a scalar, string or fieldless enum in a set."],
  ])
    assert.throws(
      () => parseModule("namespace bad\n" + text, "bad.blood"),
      (error) => {
        const [, at, found] = /^bad\.blood:(\d+):\d+: (.*)$/s.exec(error.message)
        assert.equal(Number(at), line, error.message)
        if (typeof message === "string") assert.equal(found, message)
        else assert.match(found, message)
        return true
      },
    )
})
