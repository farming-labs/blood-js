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

const dir = mkdtempSync(join(tmpdir(), "blood-js-reserved-names-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  `/// @js camelCase
namespace names

const r#loop: i32 = 7

/// An entry of a schema.
pub struct Entry {
    /// The text to look for.
    pub r#match: str,
    /// The allowed values.
    pub r#enum: Vec<str>,
    /// The value to use instead of a missing one.
    pub default: Option<i32>,
    pub class: str = "none",
    pub r#const_value: i32 = r#loop,
    pub r#size: u32 = 1u32,
}
/// @js enum
pub enum Keyword {
    /// Repeat it.
    r#loop,
    default,
    r#if,
}
/// @js enum number
@derive(Eq, Hash)
pub enum Exit { r#true, r#false }
pub enum Step {
    r#return,
    r#for { r#let: i32, new: Option<Keyword> },
    import(Entry),
}
/// @js union
pub enum Input { r#break, r#match(str), delete(i32) }
/// @js error
@derive(Show)
pub enum Fault { r#continue { r#while: i32 }, void }

pub fn r#test(r#match: Entry, r#fn: bool = true) -> Entry {
    let out = r#match.clone()
    if r#fn { out.r#const_value += 1 }
    out
}
pub fn rules(values: Vec<Entry>) -> Map<str, Entry> {
    let out = std.Map.new<str, Entry>()
    for value in values { out.insert(value.r#match.clone(), value.clone()) }
    out
}
pub fn steps(values: Vec<Step>) -> Vec<Step> { values.clone() }
pub fn step(value: Step) -> Step { value.clone() }
pub fn input(value: Input) -> Input { value.clone() }
pub fn keyword(value: Keyword) -> Keyword { if value is .r#loop { .r#if } else { .r#loop } }
pub fn exit(ok: bool) -> Exit { if ok { .r#true } else { .r#false } }
pub fn set_of(values: Set<Exit>) -> u64 { values.len() }
pub fn r#move(value: Entry, r#match: (Entry, Keyword) -> Step) -> Step { r#match(value, .default) }
pub fn check(count: i32) -> i32 fails { Fault } {
    if count == 0 { fail .void }
    if count < 0 { fail .r#continue { r#while: count } }
    count
}
/// @js async
pub fn r#loop_later(r#match: Entry) -> Step { .import(r#match.clone()) }

/// @js portable
pub struct Cache { priv values: Map<str, i32>, priv at: i32 }
pub fn Cache.new(start: i32 = 0) -> Cache { Cache { values: std.Map.new<str, i32>(), at: start } }
pub fn Cache.r#for(r#self_id: i32) -> Cache { Cache { values: std.Map.new<str, i32>(), at: r#self_id } }
/// @js this
pub fn Cache.r#let(mut cache: Cache, key: str, value: i32) { cache.values.insert(key.clone(), value) }
/// @js name=delete
pub fn Cache.remove(mut cache: Cache, key: str) -> bool { cache.values.remove(key) is .Some(_) }
pub fn Cache.r#match(cache: Cache, key: str) -> Option<i32> {
    try { .Some(cache.values.get(key)?) } catch { std.NotFound { .. } => .None }
}
/// @js get
pub fn Cache.default(cache: Cache) -> i32 { cache.at }
/// @js set name=default
pub fn Cache.set_default(mut cache: Cache, value: i32) { cache.at = value }
/// @js iterator
pub fn Cache.r#loop(mut cache: Cache) -> Option<Keyword> {
    if cache.at == 0 { return .None }
    cache.at -= 1
    .Some(.r#loop)
}
/// @js async
pub fn Cache.import(mut cache: Cache, r#fn: i32) -> i32 { cache.at += r#fn; cache.at }
` +
  readFileSync(new URL("../examples/router.blood", import.meta.url), "utf8").replace(
    /^namespace \w+\s*/,
    "",
  )
const entry = join(dir, "names.blood")
writeFileSync(entry, source)
let native, web, output
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source.replace(/^\/\/\/ @js async\n/gm, ""))
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
})
const least = { match: "a", enum: ["b"], default: null }
const full = { ...least, class: "none", constValue: 7, size: 1 }

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " fields and variants can use any word", () => {
    const { Exit, Keyword, exit, input, keyword, rules, setOf, step, steps } = api()
    assert.deepEqual(api().test(least), { ...full, constValue: 8 })
    assert.deepEqual(api().test({ ...full, class: "x" }, false), { ...full, class: "x" })
    assert.deepEqual(rules([least]), { a: full })
    const all = [
      { tag: "return" },
      { tag: "for", value: { let: 1, new: "default" } },
      { tag: "import", value: full },
    ]
    assert.deepEqual(steps(all), all)
    for (const value of all) assert.deepEqual(step(value), value)
    for (const value of [null, "a", 1]) assert.equal(input(value), value)
    assert.deepEqual({ ...Keyword }, { loop: "loop", default: "default", if: "if" })
    assert.deepEqual([keyword("loop"), keyword(Keyword.default)], ["if", "loop"])
    assert.deepEqual({ ...Exit }, { true: 0, false: 1 })
    assert.deepEqual([exit(true), exit(false), setOf(new Set([0, 1]))], [0, 1, 2n])
    const reply = (rule, word) => ({ tag: "for", value: { let: rule.constValue, new: word } })
    assert.deepEqual(api().move(least, reply), { tag: "for", value: { let: 7, new: "default" } })
  })

  test(runtime + " errors and messages use the plain names", () => {
    const { check, step } = api()
    assert.equal(check(1), 1)
    assert.throws(() => check(0), { code: "void" })
    assert.throws(() => check(-2), { code: "continue", value: { while: -2 } })
    for (const [call, message] of [
      [() => api().test({ ...least, match: 1 }), /argument `match\.match`/],
      [() => api().test(least, 1), /argument `fn`/],
      [() => step({ tag: "for", value: { let: "", new: null } }), /argument `value\.value\.let`/],
    ])
      assert.throws(call, { code: "ERR_INVALID_ARG_TYPE", message })
    assert.throws(() => step({ tag: "r#return" }), { code: "ERR_OUT_OF_RANGE" })
  })

  test(runtime + " class members can use any word", async () => {
    const { Cache } = api()
    const cache = Cache.for(2)
    assert.equal(cache.let("a", 1).let("b", 2), cache)
    assert.deepEqual([cache.match("a"), cache.delete("a"), cache.delete("a")], [1, true, false])
    assert.equal(cache.match("a"), null)
    assert.equal(cache.default, 2)
    cache.default = 3
    assert.deepEqual([...cache], ["loop", "loop", "loop"])
    assert.equal(await new Cache(1).import(4), 5)
    assert.deepEqual(await api().loopLater(least), { tag: "import", value: full })
  })

  test(runtime + " runs the documented example", () => {
    const { Router } = api()
    const router = new Router()
      .add({ match: "/api/", to: "api.internal" })
      .add({ match: "/app/", to: "web.internal", default: true })
    assert.deepEqual([router.find("/api/users"), router.delete("/api/")], ["api.internal", true])
    assert.deepEqual([router.find("/api/users"), router.delete("/api/")], ["web.internal", false])
    assert.equal(new Router().find("/"), null)
  })
}

test("declarations accept the names and keep the documentation", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  assert.ok(!types.includes("r#"))
  assert.match(types, /The text to look for\.\n   \*\/\n  match: string\n/)
  assert.match(types, /Repeat it\.\n   \*\/\n  readonly loop: "loop"\n/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Cache, Exit, Keyword, Router, check, loopLater, step, test, type Entry, type Fault, type Rule } from "./native/index.js"
import { instantiate } from "./web/index.js"
const rule: Entry = { match: "a", enum: [], default: null }
const size: number = test(rule, false).size
const kind: "loop" | "default" | "if" = Keyword.default
const exit: 1 = Exit.false
const cache: Cache = Cache.for(1).let("a", 1)
const removed: boolean = cache.delete("a")
cache.default = cache.default + 1
const words: Keyword[] = [...cache]
const total: Promise<number> = cache.import(1, new AbortController().signal)
const next = step({ tag: "for", value: { let: 1, new: Keyword.if } })
if (next.tag === "import") { const text: string = next.value.match }
const later = await loopLater(rule)
try { check(0) } catch (error) { const code: "continue" | "void" = (error as Fault).code }
const web = await instantiate(new Uint8Array())
web.Cache.for(1).let("a", 1).delete("a")
// @ts-expect-error The name has no prefix in JavaScript.
rule["r#match"]
const route: Rule = { match: "/", to: "" }
const found: string | null = new Router().add(route).find("/")
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("names that JavaScript cannot declare still fail at their source line", () => {
  const parse = (text) => parseModule("namespace bad\n" + text, "bad.blood")
  const reserved = (name) => `Rename '${name}'. This name is reserved in JavaScript modules.`
  const shelf = "pub struct Shelf { priv n: i32 }\npub fn Shelf.new() -> Shelf { Shelf { n: 1 } }\n"
  for (const [text, line, message] of [
    ["pub fn default() { }", 2, reserved("default")],
    ["pub fn r#for() { }", 2, reserved("for")],
    ["pub fn f(r#return: i32) { }", 2, reserved("return")],
    ["/// @js name=delete\npub fn f() { }", 3, reserved("delete")],
    ["/// @js const name=class\npub const C: i32 = 1", 3, reserved("class")],
    [shelf + "pub fn Shelf.then(shelf: Shelf) { }", 4, reserved("then")],
    [shelf + "/// @js name=then\npub fn Shelf.run(shelf: Shelf) { }", 5, reserved("then")],
    [
      shelf + "/// @js name=new\npub fn Shelf.run(shelf: Shelf) { }",
      5,
      "Rename the reserved class member 'new'.",
    ],
    [
      shelf + "pub fn Shelf.dispose(shelf: Shelf) { }",
      4,
      "Put `/// @js dispose` above this function, or rename it. Every class has a `dispose` method.",
    ],
    [
      "pub struct r#match { pub n: i32 }\npub fn f(m: r#match) { }",
      2,
      "Rename 'r#match'. A public type needs a name that is no keyword in Blood.",
    ],
    [
      "pub struct R { pub __proto__: i32 }\npub fn f(r: R) { }",
      2,
      "Invalid or duplicate field '__proto__' in 'R'.",
    ],
    [
      "pub struct R { pub r#match: i32, pub match_: i32,\n/// @js name=match\npub n: i32 }\npub fn f(r: R) { }",
      4,
      "Invalid or duplicate field 'match' in 'R'.",
    ],
  ])
    assert.throws(
      () => parse(text),
      (error) => {
        assert.match(error.message, new RegExp(`^bad\\.blood:${line}:\\d+: `), text)
        assert.equal(error.message.replace(/^bad\.blood:\d+:\d+: /, ""), message, text)
        return true
      },
    )
  assert.throws(() => parseModule("namespace r#loop\npub fn f() { }", "bad.blood"), {
    message: "bad.blood:1:11: Expected a namespace name. Use a plain identifier.",
  })
})
