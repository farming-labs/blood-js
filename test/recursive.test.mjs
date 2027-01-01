import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-recursive-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  `/// @js camelCase
namespace trees

/// @js opaque
@derive(Copy)
pub struct JSValue { pub slot: u64 }
/// @js reference
@derive(Copy)
pub struct JSReference { pub slot: u64 }
/// @js date
@derive(Copy)
pub struct JSDate { pub milliseconds: i64 }

/// A folder or a file.
@derive(Show)
pub struct Entry {
    /// The last part of the path.
    pub r#match: str,
    pub size: f64 = 1.5,
    pub children: Vec<Entry> = [],
    /// @js name=main-entry
    pub main: Option<Entry> = .None,
}
/// An arithmetic expression.
pub enum Expr {
    Number(f64),
    Add { left: Expr, right: Expr },
    Negate(Expr),
    Call(str, Vec<Expr>),
    Table(Map<str, Expr>),
}
/// @js union
pub enum Nested { Text(str), Deep(Vec<Nested>) }
pub struct Comment {
    pub text: str,
    pub replies: Map<str, Comment>,
    pub sorted: std.BTreeMap<str, Comment>,
    pub rows: Option<Vec<Vec<Comment>>>,
    pub pairs: Vec<(Comment, i32)>,
}
pub struct Left { pub n: i32, pub right: Option<Right> }
pub struct Right { pub all: Vec<Left>, pub n: i32 = 2 }
pub enum Label { Name(str), Pair(Label, Label) }
/// @js enum
pub enum Kind { Small, Large }
pub struct Mixed {
    pub data: Vec<u16>,
    pub at: JSDate,
    pub raw: JSValue,
    pub kept: JSReference,
    pub kind: Option<Kind>,
    pub labels: Set<str>,
    pub json: std.json.Value,
    pub big: u64,
    pub next: Option<Mixed>,
}
pub struct Site { pub name: str, pub root: Entry }
pub enum Change { Replace(Entry), Nothing }

pub fn entry(value: Entry) -> Entry { value.clone() }
pub fn total(value: Entry) -> f64 {
    let sum = value.size
    for child in value.children { sum += total(child) }
    if value.main is .Some(main) { sum += total(main) }
    sum
}
pub fn expr(value: Expr) -> Expr { value.clone() }
pub fn value_of(value: Expr) -> Result<f64, str> {
    match value {
        .Number(n) => .Ok(n),
        .Add { left, right } => .Ok(value_of(left)? + value_of(right)?),
        .Negate(inner) => .Ok(0.0 - value_of(inner)?),
        .Call(name, args) => {
            if name != "sum" { return .Err("Unknown function $name.") }
            let sum = 0.0
            for arg in args { sum += value_of(arg)? }
            .Ok(sum)
        },
        .Table(_) => .Err("A table has no value."),
    }
}
pub fn nested(value: Nested) -> Nested { value.clone() }
pub fn comment(value: Comment) -> Comment { value.clone() }
pub fn left(value: Left) -> Left { value.clone() }
pub fn right(value: Right) -> Right { value.clone() }
pub fn label(value: Label) -> Label { value.clone() }
pub fn mixed(value: Mixed) -> Mixed { value.clone() }
pub fn site(value: Site) -> Site { value.clone() }
pub fn change(value: Change) -> Change { value.clone() }
pub fn by_name(values: Vec<Entry>) -> Map<str, Entry> {
    let out = Map.new<str, Entry>()
    for value in values { out.insert(value.r#match.clone(), value.clone()) }
    out
}
pub fn maybe(value: Option<Entry> = .None) -> Option<Entry> {
    if value is .Some(inner) { .Some(inner.clone()) } else { .None }
}
pub fn swap(value: (Entry, i32)) -> (i32, Entry) { (value.1, value.0.clone()) }
/// @js types=Entry
pub fn last<T: std.Clone>(values: Vec<T>) -> T { values[values.len() - 1u64].clone() }
pub fn visit(value: Entry, change: Entry -> Entry) -> Entry { change(value) }
pub fn each(value: Entry, seen: (str, Option<Entry>) -> ()) {
    seen(value.r#match, if value.main is .Some(main) { .Some(main.clone()) } else { .None })
    for child in value.children { each(child, seen) }
}
/// @js async
pub fn later(value: Entry) -> Entry { value.clone() }
/// @js error
@derive(Show)
pub enum Fault { Empty, Broken(Vec<Entry>) }
pub fn first(value: Entry) -> Entry fails { Fault } {
    if value.children.len() == 0u64 { fail .Empty }
    if value.children.len() > 1u64 { fail .Broken(value.children.clone()) }
    value.children[0].clone()
}

/// @js portable
pub struct Walker { priv todo: Vec<Entry>, priv start: Entry }
pub fn Walker.new(start: Entry) -> Walker {
    Walker { todo: [start.clone()], start: start.clone() }
}
/// @js get
pub fn Walker.start(walker: Walker) -> Entry { walker.start.clone() }
/// @js set name=start
pub fn Walker.set_start(mut walker: Walker, value: Entry) { walker.start = value.clone() }
/// @js iterator
pub fn Walker.next(mut walker: Walker) -> Option<Entry> {
    if walker.todo.try_pop() is .Some(entry) {
        for child in entry.children { walker.todo.push(child.clone()) }
        return .Some(entry.clone())
    }
    .None
}

/// @js portable
pub struct Token { priv text: str }
pub fn Token.text(token: Token) -> str { token.text.clone() }
/// @js external portable
pub struct Mark { priv n: i32 }
pub fn Mark.n(mark: Mark) -> i32 { mark.n }
pub struct Tree {
    pub token: Token,
    pub children: Vec<Tree>,
    pub named: Map<str, Tree>,
    pub mark: Option<Mark>,
}
fn token(text: str) -> Token { Token { text: text.clone() } }
fn leaf(text: str) -> Tree {
    Tree { token: token(text), children: Vec.new<Tree>(), named: Map.new<str, Tree>(), mark: .None }
}
pub fn grow(levels: u32) -> Tree {
    let out = leaf("0")
    for i in 1u32..levels {
        let next = leaf("$i")
        next.children.push(move out)
        next.named.insert("x", leaf("named $i"))
        next.mark = .Some(Mark { n: i.to_i32() })
        out = move next
    }
    out
}
pub fn grow_or_fail(ok: bool) -> Result<Tree, str> { if ok { .Ok(grow(2u32)) } else { .Err("no") } }
/// @js async
pub fn grow_later(levels: u32) -> Tree { grow(levels) }

pub fn chain(levels: u32) -> Entry {
    let out = Entry { r#match: "" }
    for _ in 1u32..levels {
        let children = Vec.new<Entry>()
        children.push(move out)
        out = Entry { r#match: "", children: move children }
    }
    out
}
pub fn linked(levels: u32) -> Entry {
    let out = Entry { r#match: "" }
    for _ in 1u32..levels { out = Entry { r#match: "", main: .Some(move out) } }
    out
}
pub fn negate(levels: u32) -> Expr {
    let out = Expr.Number(1.0)
    for _ in 1u32..levels { out = Expr.Negate(move out) }
    out
}
pub fn add(levels: u32) -> Expr {
    let out = Expr.Number(1.0)
    for _ in 1u32..levels { out = Expr.Add { left: Expr.Number(2.0), right: move out } }
    out
}
pub fn bury(levels: u32) -> Nested {
    let out = Nested.Text("a")
    for _ in 1u32..levels {
        let items = Vec.new<Nested>()
        items.push(move out)
        out = Nested.Deep(move items)
    }
    out
}
fn note() -> Comment {
    Comment { text: "", replies: Map.new(), sorted: std.BTreeMap.new(), rows: .None, pairs: [] }
}
pub fn rows(levels: u32) -> Comment {
    let out = note()
    for _ in 1u32..levels {
        let row = Vec.new<Comment>()
        row.push(move out)
        let rows = Vec.new<Vec<Comment>>()
        rows.push(move row)
        out = note()
        out.rows = .Some(move rows)
    }
    out
}
pub fn grid(levels: u32) -> Vec<Vec<Entry>> {
    let row = Vec.new<Entry>()
    row.push(chain(levels))
    let out = Vec.new<Vec<Entry>>()
    out.push(move row)
    out
}
pub fn same_grid(value: Vec<Vec<Entry>>) -> Vec<Vec<Entry>> { value.clone() }
` +
  readFileSync(new URL("../examples/outline.blood", import.meta.url), "utf8").replace(
    /^namespace \w+\s*/,
    "",
  )
const entry = join(dir, "trees.blood")
writeFileSync(entry, source)
let native, web, output, load
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source.replace(/^\/\/\/ @js async\n/gm, ""))
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  load = () => instantiate(readFileSync(wasm.binary))
  web = await load()
})

const full = (match, children = [], main = null, size = 1.5) => {
  return { match, size, children, "main-entry": main }
}
function nest(levels, value, next) {
  for (let i = 1; i < levels; i++) value = next(value)
  return value
}

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)
  // A callback that fails closes its WebAssembly instance.
  const fresh = () => (runtime === "native" ? native : load())

  test(runtime + " records and enums contain their own type", () => {
    const { comment, entry, expr, label, left, nested, right, total, valueOf } = api()
    assert.deepEqual(entry({ match: "a" }), full("a"))
    assert.deepEqual(
      entry({ match: "a", children: [{ match: "ሰላም", "main-entry": { match: "", size: 2 } }] }),
      full("a", [full("ሰላም", [], full("", [], null, 2))]),
    )
    const sizes = { match: "", size: 1, children: [{ match: "", size: 2, children: undefined }] }
    assert.equal(total({ ...sizes, "main-entry": { match: "", size: 4 } }), 7)

    const args = [
      { tag: "Number", value: 1 },
      { tag: "Negate", value: { tag: "Number", value: 3 } },
    ]
    const sum = { tag: "Call", value: ["sum", args] }
    const add = { tag: "Add", value: { left: sum, right: { tag: "Number", value: 0.5 } } }
    for (const value of [sum, add, { tag: "Table", value: { a: add, "": sum } }])
      assert.deepEqual(expr(value), value)
    assert.equal(valueOf(add), -1.5)
    for (const value of ["a", [], ["a", ["b", []], "c"]]) assert.deepEqual(nested(value), value)

    const leaf = { text: "x", replies: {}, sorted: {}, rows: null, pairs: [] }
    const most = {
      text: "a",
      replies: { b: leaf, "": leaf },
      sorted: { z: leaf, a: { ...leaf, rows: [[leaf], [], [leaf, leaf]] } },
      rows: [[]],
      pairs: [
        [leaf, 1],
        [{ ...leaf, pairs: [[leaf, 2]] }, 3],
      ],
    }
    assert.deepEqual(comment(most), most)
    assert.deepEqual(Object.keys(comment(most).sorted), ["a", "z"])

    // Two types that contain each other.
    const all = [
      { n: 2, right: null },
      { n: 3, right: { all: [] } },
    ]
    assert.deepEqual(left({ n: 1, right: { all } }), {
      n: 1,
      right: { all: [all[0], { n: 3, right: { all: [], n: 2 } }], n: 2 },
    })
    assert.deepEqual(right({ all: [all[0]], n: 4 }), { all: [all[0]], n: 4 })
    const name = { tag: "Name", value: "a" }
    const pair = { tag: "Pair", value: [name, { tag: "Pair", value: [name, name] }] }
    assert.deepEqual(label(pair), pair)
  })

  test(runtime + " trees stand next to every other value", () => {
    const { byName, change, createReference, getReference, last, maybe, mixed, site, swap } = api()
    const identity = { any: Symbol("any") }
    const kept = createReference(identity)
    const inner = {
      data: Uint16Array.of(1, 2),
      at: new Date(5),
      raw: identity,
      kept,
      kind: "Large",
      labels: new Set(["a"]),
      json: { a: [1, null] },
      big: 2n ** 63n,
      next: null,
    }
    const outer = { ...inner, data: Uint16Array.of(3), raw: undefined, kind: null, next: inner }
    const back = mixed(outer)
    assert.deepEqual(back, outer)
    assert.equal(back.next.raw, identity)
    assert.equal(getReference(back.next.kept), identity)

    const a = { match: "a" }
    assert.deepEqual(byName([a, { match: "b", children: [{ match: "c" }] }]), {
      a: full("a"),
      b: full("b", [full("c")]),
    })
    assert.deepEqual([maybe(), maybe(null), maybe(a)], [null, null, full("a")])
    assert.deepEqual(swap([a, 2]), [2, full("a")])
    assert.deepEqual(last([a, { match: "b", children: [a] }]), full("b", [full("a")]))
    assert.deepEqual(site({ name: "x", root: a }), { name: "x", root: full("a") })
    assert.deepEqual(change({ tag: "Replace", value: a }), { tag: "Replace", value: full("a") })
    assert.deepEqual(change({ tag: "Nothing" }), { tag: "Nothing" })
  })

  test(runtime + " callbacks, errors, classes and workers use trees", async () => {
    const { Walker, each, first, later, visit } = api()
    const a = { match: "a" }
    const b = { match: "b", "main-entry": { match: "c" } }
    assert.deepEqual(
      visit(a, (value) => ({ match: value.match + "!", children: [value] })),
      full("a!", [full("a")]),
    )
    const seen = []
    each({ match: "a", children: [b] }, (...args) => seen.push(args))
    assert.deepEqual(seen, [
      ["a", null],
      ["b", full("c")],
    ])

    assert.deepEqual(first({ match: "", children: [b] }), full("b", [], full("c")))
    assert.throws(() => first(a), { code: "Empty" })
    assert.throws(() => first({ match: "", children: [a, { match: "b", children: [a] }] }), {
      code: "Broken",
      value: [full("a"), full("b", [full("a")])],
    })

    const walker = new Walker({ match: "a", children: [b, { match: "d", children: [a] }] })
    assert.deepEqual(
      [...walker].map((entry) => entry.match),
      ["a", "d", "a", "b"],
    )
    assert.equal(walker.start.children.length, 2)
    walker.start = b
    assert.deepEqual(walker.start, full("b", [], full("c")))
    assert.deepEqual(await later({ match: "a", children: [b] }), {
      ...full("a", [full("b", [], full("c"))]),
    })
  })

  test(runtime + " trees can hold instances", async () => {
    const { Mark, Token, grow, growLater, growOrFail } = api()
    const plain = ({ token, children, named, mark }) => ({
      text: token.text(),
      children: children.map(plain),
      named: Object.fromEntries(Object.entries(named).map(([key, tree]) => [key, plain(tree)])),
      mark: mark && Mark.n(mark),
    })
    const leaf = (text) => ({ text, children: [], named: {}, mark: null })
    const one = { text: "1", children: [leaf("0")], named: { x: leaf("named 1") }, mark: 1 }
    const two = { text: "2", children: [one], named: { x: leaf("named 2") }, mark: 2 }
    assert.deepEqual(plain(grow(3)), two)
    assert.deepEqual(plain(await growLater(3)), two)
    assert.deepEqual(plain(growOrFail(true)), one)
    assert.throws(() => growOrFail(false), { message: "no" })
    assert.ok(grow(1).token instanceof Token)
    let count = 0
    for (let tree = grow(256); tree; tree = tree.children[0], count++) {
      tree.token.dispose()
      assert.throws(() => tree.token.text(), { code: "ERR_BLOOD_DISPOSED" })
    }
    assert.equal(count, 256)
    for (let i = 0; i < 20; i++) assert.throws(() => grow(300), { code: "ERR_BLOOD_RESULT" })
    assert.deepEqual(plain(grow(3)), two)
  })

  test(runtime + " refuses a value that is too deep or contains itself", async () => {
    const number = { tag: "Number", value: 1 }
    const comment = { text: "", replies: {}, sorted: {}, rows: null, pairs: [] }
    // Each object and array is one level, so the greatest depth depends on the type.
    const shapes = [
      ["chain", "entry", 256, full(""), (inner) => full("", [inner])],
      ["linked", "entry", 512, full(""), (inner) => full("", [], inner)],
      ["negate", "expr", 512, number, (value) => ({ tag: "Negate", value })],
      [
        "add",
        "expr",
        256,
        number,
        (right) => ({ tag: "Add", value: { left: { tag: "Number", value: 2 }, right } }),
      ],
      ["bury", "nested", 512, "a", (inner) => [inner]],
      ["rows", "comment", 171, comment, (inner) => ({ ...comment, rows: [[inner]] })],
      ["grid", "sameGrid", 255, full(""), (inner) => full("", [inner]), (tree) => [[tree]]],
    ]
    const result = {
      code: "ERR_BLOOD_RESULT",
      message: "Blood returned a value with more than 512 levels.",
    }
    const argument = {
      name: "RangeError",
      code: "ERR_OUT_OF_RANGE",
      message: "Pass a value with at most 512 levels for argument `value`.",
    }
    for (const [make, same, most, first, next, around = (tree) => tree] of shapes) {
      const deepest = around(nest(most, first, next))
      assert.deepEqual(api()[make](most), deepest, make)
      assert.deepEqual(api()[same](deepest), deepest, make)
      for (const extra of [1, 2, 3, 1000])
        assert.throws(() => api()[make](most + extra), result, make)
      assert.throws(() => api()[same](around(nest(most + 1, first, next))), argument, make)
      assert.deepEqual(api()[make](2), around(next(first)), make)
    }
    const cycle = { match: "a", children: [{ match: "b" }] }
    cycle.children.push(cycle)
    assert.throws(() => api().entry(cycle), argument)
    const { visit } = await fresh()
    assert.throws(() => visit({ match: "a" }, () => cycle), {
      message: "Pass a value with at most 512 levels for argument `callback result`.",
    })
    // The same object in two places is not a cycle.
    const shared = { match: "c" }
    const children = [shared, shared]
    assert.deepEqual(api().entry({ match: "a", children }), full("a", [full("c"), full("c")]))
  })

  test(runtime + " names the part of a tree that is wrong", async () => {
    const { entry, expr, later, nested, valueOf } = api()
    const { visit } = await fresh()
    const call = (...args) => ({ tag: "Negate", value: { tag: "Call", value: ["min", args] } })
    assert.throws(() => valueOf(call()), { message: "Unknown function min." })
    for (const [run, code, message] of [
      [
        () => expr(call({ tag: "Nothing" })),
        "ERR_OUT_OF_RANGE",
        "Pass a declared enum variant for argument `value.value.value.1.0.tag`.",
      ],
      [
        () => nested(["a", [1]]),
        "ERR_INVALID_ARG_TYPE",
        "Pass a declared union member for argument `value.1.0`.",
      ],
      [
        () => entry({ match: "a", children: [{ match: "b", "main-entry": { match: 1 } }] }),
        "ERR_INVALID_ARG_TYPE",
        "Pass a string for argument `value.children.0.main-entry.match`.",
      ],
      [
        () => visit({ match: "a" }, () => ({ match: "a", children: [{}] })),
        "ERR_INVALID_ARG_TYPE",
        "Pass an own property for argument `callback result.children.0.match`.",
      ],
    ])
      assert.throws(run, { code, message })
    const error = new Error("stop")
    const thrower = {
      get match() {
        throw error
      },
    }
    assert.throws(
      () => entry({ match: "a", children: [thrower] }),
      (thrown) => thrown === error,
    )
    await assert.rejects(async () => later({ match: "a", children: [{}] }), {
      code: "ERR_INVALID_ARG_TYPE",
    })
    assert.deepEqual(entry({ match: "a" }), full("a"))
  })

  test(runtime + " runs the documented example", () => {
    const { contents, outline } = api()
    const install = { title: "Install", children: [{ title: "macOS", children: [] }] }
    const found = outline("# Guide\nText\n## Install\n### macOS\n## Use\n# API")
    assert.deepEqual(found, [
      { title: "Guide", children: [install, { title: "Use", children: [] }] },
      { title: "API", children: [] },
    ])
    assert.equal(contents(found), "- Guide\n  - Install\n    - macOS\n  - Use\n- API\n")
    assert.equal(contents([{ title: "Home", children: [{ title: "a" }] }]), "- Home\n  - a\n")
  })
}

test("the deepest values fit at the end of the JavaScript stack", () => {
  // V8 ends the process if it collects garbage while native code is far beyond that end.
  const program = `
const api = require(process.argv[1])
const [make, same, levels] = process.argv.slice(2)
const value = api[make](+levels)
let calls = 0
function descend() {
  try { descend() } catch {}
  if (calls < 100 && api[same](value)) calls++
}
descend()
console.log(calls)
`
  for (const [make, same, levels] of [
    ["chain", "entry", 256],
    ["linked", "entry", 512],
    ["negate", "expr", 512],
    ["add", "expr", 256],
    ["bury", "nested", 512],
  ]) {
    const args = ["--max-semi-space-size=1", "-e", program, output.binary, make, same, levels]
    const run = spawnSync(process.execPath, args.map(String), { encoding: "utf8" })
    assert.equal(run.stdout, "100\n", `${make} ${run.signal} ${run.stderr}`)
  }
})

test("declarations refer to the type itself", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  assert.match(types, /export type Nested = string \| Nested\[\]\n/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Walker, entry, expr, grow, label, left, nested, outline, type $Entry, type Entry, type Expr, type Label, type Nested, type Section } from "./native/index.js"
import { instantiate } from "./web/index.js"
const tree: Entry = { match: "a", children: [{ match: "b", "main-entry": null }] }
const full: $Entry = entry(tree)
const size: number = full.children[0]!.children[0]!.size
const main: number | undefined = full["main-entry"]?.size
function total(value: Expr): number {
  switch (value.tag) {
    case "Number": return value.value
    case "Add": return total(value.value.left) + total(value.value.right)
    case "Negate": return -total(value.value)
    case "Call": return value.value[1].reduce((sum, arg) => sum + total(arg), 0)
    case "Table": return Object.values(value.value).map(total).length
  }
}
total(expr({ tag: "Add", value: { left: { tag: "Number", value: 1 }, right: { tag: "Table", value: {} } } }))
const deep: Nested = nested(["a", ["b", []]])
const name: Label = { tag: "Name", value: "a" }
const pair: Label = label({ tag: "Pair", value: [name, name] })
const n: number | undefined = left({ n: 1, right: { all: [] } }).right?.all[0]?.right?.n
const text: string = grow(2).children[0]!.token.text()
const starts: $Entry[] = [...new Walker(tree)]
const sections: Section[] = outline("# a")
const web = await instantiate(new Uint8Array())
const back: $Entry = web.entry(web.entry(tree))
// @ts-expect-error A nested value has the same type.
entry({ match: "a", children: [{ match: 1 }] })
// @ts-expect-error A variant of the inner value is missing.
expr({ tag: "Negate", value: { tag: "Nothing" } })
// @ts-expect-error A list contains texts and lists.
nested(["a", [1]])
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("types without an end and other mistakes fail at their source line", () => {
  const parse = (text) => parseModule("namespace bad\n" + text, "bad.blood")
  const endless = (name) =>
    `Recursive type '${name}' has no end. Put it in an Option, a collection or one of several variants.`
  for (const [text, line, message] of [
    ["pub struct A { pub a: A }\npub fn f(a: A) { }", 2, endless("A")],
    ["pub struct A { pub b: (i32, B) }\npub struct B { pub a: A }\npub fn f(a: A) { }", 2, "A"],
    ["pub enum A { One(A), Two { a: i32, b: A } }\npub fn f() -> A { }", 2, endless("A")],
    [
      "/// @js union\npub enum U { Text(str), All(Vec<U>) }\npub struct A { pub u: Option<U> }\npub fn f(a: A) { }",
      4,
      "Remove Option from this untagged union. Use an empty variant for null.",
    ],
    ["pub struct A { priv a: Option<A> }\npub fn f(a: A) { }", 2, undefined],
  ])
    assert.throws(
      () => parse(text),
      (error) => {
        assert.match(error.message, new RegExp(`^bad\\.blood:${line}:\\d+: `), text)
        if (message)
          assert.equal(
            error.message.replace(/^bad\.blood:\d+:\d+: /, ""),
            message.length === 1 ? endless(message) : message,
            text,
          )
        return true
      },
    )
})
