import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const entry = fileURLToPath(new URL("../examples/tasks.blood", import.meta.url))
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-annotations-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("a source annotation selects the same public name and worker in every Node entry", async (t) => {
  const dir = fixture(t)
  const out = build({ entry, outDir: join(dir, "addon"), release: true })
  assert.deepEqual(out.exports, ["applyTwice", "addOne"])
  const raw = createRequire(import.meta.url)(out.binary)
  const esm = await import(pathToFileURL(out.esm))
  assert.equal(esm.applyTwice, raw.applyTwice)
  assert.equal(raw.apply_twice, undefined)
  const result = raw.applyTwice(40, raw.addOne)
  assert.ok(result instanceof Promise)
  assert.equal(await result, 42)
  assert.equal(raw.addOne(1), 2)
  assert.equal(readFileSync(out.types, "utf8"), generateTypes({ entry }))
  assert.match(generateTypes({ entry }), /Apply a JavaScript transformation twice/)
  assert.doesNotMatch(generateTypes({ entry }), /@js|apply_twice/)
  assert.match(generateTypes({ entry, async: ["addOne"] }), /addOne\(.*\): Promise<number>/)
  assert.throws(() => generateTypes({ entry, async: ["add_one"] }), { code: "ERR_BLOOD_ASYNC" })
  assert.throws(() => buildWasm({ entry, outDir: join(dir, "wasm") }), { code: "ERR_BLOOD_ASYNC" })
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
    import {applyTwice,addOne} from "./examples/tasks.blood"
    import assert from "node:assert/strict"
    const p=applyTwice(40,addOne)
    assert.ok(p instanceof Promise)
    assert.equal(await p,42)
    await assert.rejects(applyTwice(40,addOne,AbortSignal.abort()),{code:"ERR_BLOOD_CANCELLED"})
  `,
  ])
})

test("JS aliases work for methods and browser exports while documentation stays inert", async (t) => {
  const dir = fixture(t)
  const source = readFileSync(
    new URL("../examples/counter.blood", import.meta.url),
    "utf8",
  ).replace(
    "pub fn Counter.add",
    "/// Increase by an amount.\n/// @js name=increaseBy\npub fn Counter.add",
  )
  const file = join(dir, "test.blood")
  writeFileSync(
    file,
    source +
      `
/// A comment containing */ and an @example.
/// @js name=doubleIt
pub fn double_it(x:i32) -> i32 { x*2 }
`,
  )
  const native = build({ entry: file, outDir: join(dir, "native") })
  const web = buildWasm({ entry: file, outDir: join(dir, "web") })
  for (const mod of [
    createRequire(import.meta.url)(native.binary),
    await (await import(pathToFileURL(web.esm))).instantiate(readFileSync(web.binary)),
  ]) {
    const c = new mod.Counter(20)
    assert.equal(c.increaseBy(22), 42)
    assert.equal(c.add, undefined)
    c.dispose()
    assert.equal(mod.doubleIt(21), 42)
  }
  for (const path of [native.types, web.types]) {
    const text = readFileSync(path, "utf8")
    assert.match(text, /Increase by an amount/)
    assert.match(text, /doubleIt\(/)
    assert.doesNotMatch(text, /containing \*\//)
  }
})

test("misconfigured JS directives give source locations and cannot hide another binding", () => {
  for (const directive of [
    "",
    "name=then",
    "name=__proto__",
    "name=class",
    "name=x.y",
    "async async",
    "unknown",
    "name=a name=b",
    "name=second",
  ]) {
    assert.throws(
      () =>
        parseModule(
          "namespace demo\n/// @js " + directive + "\npub fn first() {}\npub fn second() {}",
          "input.blood",
        ),
      /input.blood:\d+:\d+:/,
    )
  }
  const counter = readFileSync(new URL("../examples/counter.blood", import.meta.url), "utf8")
  for (const [name, settings] of [
    ["new", "name=make"],
    ["value", "async"],
    ["value", "name=dispose"],
    ["value", "name=add"],
  ]) {
    assert.throws(
      () =>
        parseModule(
          counter.replace(
            "pub fn Counter." + name,
            "/// @js " + settings + "\npub fn Counter." + name,
          ),
        ),
      SyntaxError,
    )
  }
  const mod = parseModule("namespace demo\n// @js async\npub fn normal() {}")
  assert.equal(mod.functions[0].async, undefined)
})

test("settings apply beside attributes and further documentation", async (t) => {
  const dir = fixture(t)
  const entry = join(dir, "notes.blood")
  const shared = `namespace notes

/// @js enum
@derive(Copy, Show)
pub enum Level { Quiet, Loud }

/// @js union
/// Text or a number. Blood receives the matching variant.
pub enum Input { Text(str), Number(f64) }

/// @js class
@derive(
    Show, // also prints the total (for logs
)
pub struct Meter { priv total: f64 }

/// Start a meter.
@inline
/// @js name=openMeter
/// It begins at zero.
pub fn open_meter() -> Meter { Meter { total: 0.0 } }

pub fn Meter.add(mut meter: Meter, input: Input) -> f64 {
    meter.total += match input {
        .Text(text) => text.len().to_f64(),
        .Number(value) => value,
    }
    meter.total
}

/// @js get name=level
// A plain comment stays out of the types.
@inline() @overflow(trap) pub fn Meter.read_level(meter: Meter) -> Level {
    if meter.total > 10.0 { .Loud } else { .Quiet }
}

/// @js const name=LIMIT
/// The loudest value.
pub const TOP: f64 = 11.0
`
  writeFileSync(entry, shared)
  const web = buildWasm({ entry, outDir: join(dir, "web") })
  writeFileSync(
    entry,
    shared +
      `
/// Halve a value.
/// @js async
@inline
pub fn half(value: f64) -> f64 { value * 0.5 }

/// @js types=i32 name=sameInt
/// @js types=f64 name=sameNumber
@inline
pub fn same<T: Copy>(value: T) -> T { value }
`,
  )
  const native = build({ entry, outDir: join(dir, "native") })
  const node = createRequire(import.meta.url)(native.binary)
  for (const mod of [
    node,
    await (await import(pathToFileURL(web.esm))).instantiate(readFileSync(web.binary)),
  ]) {
    const meter = mod.openMeter()
    assert.ok(meter instanceof mod.Meter)
    assert.equal(meter.level, mod.Level.Quiet)
    assert.equal(meter.add("text"), 4)
    assert.equal(meter.add(7.5), 11.5)
    assert.equal(meter.level, mod.Level.Loud)
    assert.equal(mod.LIMIT, 11)
    meter.dispose()
  }
  const half = node.half(5)
  assert.ok(half instanceof Promise)
  assert.equal(await half, 2.5)
  assert.equal(node.sameInt(7), 7)
  assert.equal(node.sameNumber(0.5), 0.5)
  const types = readFileSync(native.types, "utf8")
  assert.match(types, /Start a meter\.\s+\*? ?It begins at zero\./)
  assert.match(types, /The loudest value\./)
  assert.match(types, /Halve a value\./)
  assert.doesNotMatch(types, /@js|plain comment/)
})

test("attributes can stand on types, fields and variants", async (t) => {
  const dir = fixture(t)
  const entry = join(dir, "feed.blood")
  writeFileSync(
    entry,
    `namespace feed

pub type Age = u32 where self < 200
/// A person who reads the feed.
/// @js name=Person
@std.Json(rename_all: "camelCase")
@derive(std.Json)
pub struct Reader {
    pub first_name: str,
    /// Most readers have none.
    /// @js name=nickname
    @std.Json(omit_empty, alias: "nick)")
    pub nick: Option<str> = .None,
    @std.Json(rename: "years (full)")
    /// In years.
    pub age: u32,
}

/// @js case=kebab-case
@derive(std.Json)
@std.Json(rename_all: "SCREAMING_SNAKE_CASE")
pub enum Event {
    @std.Json(rename: "in") SignedIn,
    /// The session ended.
    @std.Json(rename: "out")
    SignedOut { @std.Json(rename: "why") reason: str, at: u32 },
}

pub fn write(reader: Reader) -> str { std.json.encode(reader) }
pub fn read(text: str) -> Event fails { std.json.Bad } { std.json.decode<Event>(text)? }
pub fn next(age: Age) -> u32 { age + 1 }
`,
  )
  const native = build({ entry, outDir: join(dir, "native") })
  const web = buildWasm({ entry, outDir: join(dir, "web") })
  for (const { next, read, write } of [
    createRequire(import.meta.url)(native.binary),
    await (await import(pathToFileURL(web.esm))).instantiate(readFileSync(web.binary)),
  ]) {
    const reader = { first_name: "Ada", age: 36 }
    assert.equal(write(reader), '{"firstName":"Ada","years (full)":36}')
    assert.equal(
      write({ ...reader, nickname: "A" }),
      '{"firstName":"Ada","nick":"A","years (full)":36}',
    )
    assert.deepEqual(read('"in"'), { tag: "signed-in" })
    assert.deepEqual(read('{"out":{"why":"idle","at":5}}'), {
      tag: "signed-out",
      value: { reason: "idle", at: 5 },
    })
    assert.equal(next(36), 37)
  }
  const types = readFileSync(native.types, "utf8")
  assert.match(types, /\* A person who reads the feed\.\n \*\/\nexport interface Person \{/)
  assert.match(types, /\* Most readers have none\.\n   \*\/\n  nickname\?: string/)
  assert.match(types, /\* In years\.\n   \*\/\n  age: number/)
  assert.match(types, /The session ended\./)
  assert.doesNotMatch(types, /Json|@js/)
})

test("a setting without a declaration or with a misspelled name fails at its source line", () => {
  const parse = (text) =>
    parseModule("namespace bad\n" + text + "\npub fn ready() {}\n", "bad.blood")
  const unused = [
    ["/// @js async\nfn hidden() {}", 2],
    ["/// @js enum\nenum Hidden { A, B }", 2],
    ["/// @js const\n@inline\nconst HIDDEN: i32 = 1", 2],
    ['/// @js enum\n@std.Json(rename_all: "x")\n@derive(Show)\nenum Hidden { A, B }', 2],
    ["pub fn first() {}\n/// @js async\n@derive(Show", 3, ""],
    ["/// @js async\n\npub fn apart() {}", 2],
    ["/// @js async\n// A note.\n \t\n@inline\npub fn apart() {}", 2],
    ["/// @js async\r\n\r\npub fn apart() {}", 2],
    ["pub fn first() {} /// @js async\npub fn second() {}", 2],
    ["pub fn work() {\n    /// @js async\n    ready()\n}", 3],
    ["/// @js class\n@derive(Copy)\npub struct Pair<T> { priv a: T }", 2],
    ["pub fn first() {}\n/// Documentation.\n/// @js async", 4, ""],
  ]
  for (const [text, line, rest] of unused)
    assert.throws(
      () =>
        rest === undefined
          ? parse(text)
          : parseModule("namespace bad\n" + text + rest, "bad.blood"),
      {
        name: "SyntaxError",
        message: new RegExp(`^bad\\.blood:${line}:\\d+: Nothing uses this \`@js\` line\\. Put it`),
      },
      text,
    )
  for (const [marker, declaration, message] of [
    ["portabel", "struct A { priv n: i32 }", /`@js portabel` on a struct.*`@js portable`/],
    [
      "name=B",
      "struct A { pub n: i32 }",
      /Nothing uses this `@js` line\. It can only rename a type/,
    ],
    ["name=B get", "struct A { pub n: i32 }", /`@js get` on a struct/],
    ["", "struct A { pub n: i32 }", /`@js` on a struct/],
    ["toString", "struct A { pub n: i32 }", /`@js toString` on a struct/],
    ["unoin", "enum A { Text(str), Count(i32) }", /`@js unoin` on an enum.*`@js union`/],
    ["async", "enum A { One, Two }", /`@js async` on an enum/],
  ]) {
    const text = `/// @js ${marker}\n@derive(Show)\n/// More.\npub ${declaration}`
    assert.throws(() => parse(text), { name: "SyntaxError", message }, text)
    assert.throws(() => parse(text), /^SyntaxError: bad\.blood:[25]:\d+: /, text)
  }
  assert.throws(() => parse("/// @js enum\n/// @js union\npub enum A { One, Two }"), /@js enum/)
  const both = "/// @js external\n/// @js portable\npub struct A { priv n: i32 }\n"
  const { classes } = parse(both + "pub fn make() -> A { A { n: 1 } }")
  assert.deepEqual(classes, [{ kind: "class", name: "A", external: true, portable: true }])
  for (const marker of ["///@js async", "///   @js async", "///\t@js  async "])
    assert.equal(parse(marker + "\npub fn work() {}").functions[0].async, true, marker)
  for (const text of [
    "// @js async",
    "//// @js async",
    "/// @jsx async",
    'pub fn a() { "/// @js b" }',
  ])
    assert.ok(
      parse(text + "\npub fn work() {}").functions.every((fn) => !fn.async),
      text,
    )
})
