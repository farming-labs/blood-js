import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-defaults-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/defaults.blood", import.meta.url), "utf8") +
  `
@derive(Copy, Show)
pub enum Fit { Cover, Contain }
pub struct Edge { pub size: u32 = WIDTH, pub color: str = "black" }
/// The bridge has to keep the declared names while it reads the required fields first.
pub struct Card {
    pub note: Option<str> = .None // Fields can end without a comma.
    pub tags: Vec<str> = ["new"],
    pub title: str,
    pub edge: Edge = .{ color: "red" }
    pub fit: Fit = .Cover,
    pub at: u64,
}
pub fn card(value: Card) -> str {
    "\${value.note.clone() ?? "-"} \${value.tags.len()} \${value.title} \${value.edge.size} \${value.edge.color} \${value.fit} \${value.at}"
}
pub fn cards(values: Vec<Card>) -> Vec<str> { [card(value) for value in values] }
pub fn named(values: Map<str, Card>) -> Vec<str> { [card(value) for (_, value) in values.entries()] }
pub fn complete(value: Card) -> Card { value.clone() }
/// @js async
pub fn later(value: Card, times: u32 = 2, end: str = ";") -> str {
    let out = ""
    for _ in 0u32..times { out.push(card(value)); out.push(end) }
    out
}

pub enum Shape { Dot, Box(Edge), Pair { first: Edge, second: Edge = .{} } }
pub fn shapes(values: Vec<Shape>) -> str {
    let out = ""
    for value in values { out.push(match value {
        .Dot => ".",
        .Box(edge) => "[\${edge.size} \${edge.color}]",
        .Pair { first, second } => "(\${first.size} \${second.size})",
    }) }
    out
}
pub fn shape(value: Shape = .Dot) -> str { shapes([value.clone()]) }
/// @js union
pub enum Setting { Name(str), Edge(Edge), Off }
pub fn setting(value: Setting = .Off) -> str {
    match value { .Name(name) => name.clone(), .Edge(edge) => edge.color.clone(), .Off => "off" }
}

fn join(a: str, b: str) -> str { "$a$b" }
/// Every default except the last is written again outside of this namespace.
pub fn closed(
    a: str = "WIDTH, \\"x) y=",
    b: u32 = paragraphs.WIDTH,
    c: Vec<Edge> = [
        Edge { size: WIDTH }, // WIDTH stays as it is here.
        .{ size: 1 },
    ],
    d: Option<Fit> = .Some(Fit.Contain),
    e: str = join("WIDTH", r#"a"b"#),
    f: f64 = -1.5e-3,
    g: u64 = 18446744073709551615,
    h: Vec<str> = Vec.new<str>(),
    i: std.json.Value = .Null,
    j: bool = true,
) -> str {
    let fit = match d { .Some(fit) => "$fit", .None => "none" }
    "$a|$b|\${c.len()} \${c[0].size} \${c[1].color}|$fit|$e|$f|$g|\${h.len()}|\${i is .Null}|$j"
}

pub fn bytes(data: [u8] = [1, 2, 3], start: u64 = 1) -> [u8] { data[start..] }
/// @js external
pub fn view(data: [u8] = [1, 2, 3], start: u64 = 1) -> [u8] { data[start..] }
pub fn extend(move data: Vec<u8> = [1, 2], value: u8 = 3) -> Vec<u8> { data.push(value); data }
pub fn fill(mut data: [u8], value: u8 = 255) { for i in 0u64..data.len() { data[i] = value } }
pub fn apply(start: i32 = 20, step: i32 -> i32) -> i32 { step(start) }
pub fn checked(value: i32, most: i32 = 9) -> Result<i32, str> {
    if value > most { .Err("Choose at most $most.") } else { .Ok(value) }
}
@derive(Show)
pub enum Fault { Large { most: i32 } }
pub fn limited(value: i32, most: i32 = 9) -> i32 fails { Fault } {
    if value > most { fail .Large { most: most } }
    value
}
/// @js types=i32 name=pickInt
/// @js types=str name=pickText
pub fn pick<T: Clone>(value: T, other: Option<T> = .None) -> T {
    match other { .Some(other) => other.clone(), .None => value.clone() }
}

/// @js portable
pub struct Meter { priv total: i32 }
pub fn Meter.new(total: i32 = 7, previous: Option<Meter> = .None) -> Meter {
    match previous { .Some(meter) => Meter { total: total + meter.total }, .None => Meter { total: total } }
}
pub fn Meter.add(mut meter: Meter, amount: i32 = 5) -> i32 { meter.total += amount; meter.total }
pub fn Meter.sum(values: [i32], scale: i32 = 2) -> i32 {
    let total = 0
    for value in values { total += value * scale }
    total
}
/// @js async
pub fn Meter.slow(mut meter: Meter, amount: i32 = 5) -> i32 { meter.total += amount; meter.total }

/// @js external
pub struct Tank { priv level: i32 }
pub fn Tank.new(level: i32 = 1) -> Tank { Tank { level: level } }
pub fn Tank.pour(mut tank: Tank, amount: i32 = 2, twice: bool = false) -> i32 {
    tank.level += if twice { amount * 2 } else { amount }
    tank.level
}
/// @js await
pub fn visit(start: i32 = 4, step: i32 -> i32) -> i32 { step(step(start)) }
/// @js async tasks
pub fn scale(values: [f64], by: f64 = 2.0) -> Vec<f64> needs { std.tasks.Tasks } {
    std.tasks.par_map(values) { value => value * by }
}
`
const entry = join(dir, "defaults.blood")
writeFileSync(entry, source)
const none = undefined
const text = "Blood fills in every value that JavaScript leaves out."

let native, web, output
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(
    webEntry,
    source.replace(/\/\/\/ @js await\n[^]*$/, "").replace(/^\/\/\/ @js async\n/gm, ""),
  )
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " a missing argument takes the default from Blood", () => {
    const { closed, pickInt, pickText, rule, wrap } = api()
    assert.equal(rule(), "-".repeat(40))
    assert.equal(rule(3), "---")
    assert.equal(rule(3, "="), "===")
    assert.equal(rule(none, "="), "=".repeat(40))
    assert.equal(rule(none, none), rule())
    assert.deepEqual(wrap(text), ["Blood fills in every value that", "JavaScript leaves out."])
    assert.deepEqual(wrap(text, {}), wrap(text))
    assert.deepEqual(wrap(text, { width: 24, indent: "> ", limit: 2 }), [
      "> Blood fills in every",
      "> value that JavaScript",
    ])
    assert.equal(pickInt(1), 1)
    assert.equal(pickInt(1, none), 1)
    assert.equal(pickInt(1, null), 1)
    assert.equal(pickInt(1, 0), 0)
    assert.equal(pickText("a", ""), "")
    const blood =
      'WIDTH, "x) y=|40|2 40 black|Fit.Contain|WIDTHa"b|-0.0015|18446744073709551615|0|true|true'
    assert.equal(closed(), blood)
    assert.equal(closed(...Array(10).fill(none)), blood)
    assert.equal(
      closed("", 0, [{}, { color: "" }], null, "", 0, 0n, ["a"], {}, false),
      "|0|2 40 |none||0.0|0|1|false|false",
    )
  })

  test(runtime + " a missing property takes the default from Blood", () => {
    const { card, cards, complete, named, setting, shape, shapes } = api()
    const least = { title: "ሰላም", at: 1n }
    const filled = {
      note: null,
      tags: [],
      title: "",
      edge: { size: 0, color: "" },
      fit: "Contain",
      at: 0n,
    }
    assert.equal(card(least), "- 1 ሰላም 40 red Fit.Cover 1")
    assert.equal(card(filled), "- 0  0  Fit.Contain 0")
    assert.equal(card({ ...least, note: "n", edge: {} }), "n 1 ሰላም 40 black Fit.Cover 1")
    const empty = { note: none, tags: none, edge: none, fit: none }
    assert.equal(card({ ...least, ...empty }), card(least))
    assert.equal(card({ ...least, edge: { size: none } }), "- 1 ሰላም 40 black Fit.Cover 1")
    assert.deepEqual(cards([least, filled, least]), [card(least), card(filled), card(least)])
    assert.deepEqual(named({ a: least, b: { ...least, edge: { size: 3 } } }), [
      card(least),
      "- 1 ሰላም 3 black Fit.Cover 1",
    ])
    assert.deepEqual(complete(least), {
      note: null,
      tags: ["new"],
      title: "ሰላም",
      edge: { size: 40, color: "red" },
      fit: "Cover",
      at: 1n,
    })
    assert.deepEqual(complete(filled), filled)
    assert.equal(
      shapes([
        { tag: "Dot" },
        { tag: "Box", value: {} },
        { tag: "Box", value: { size: 2, color: "x" } },
        { tag: "Pair", value: { first: { size: 1 }, second: {} } },
      ]),
      ".[40 black][2 x](1 40)",
    )
    assert.equal(shape(), ".")
    assert.equal(shape({ tag: "Pair", value: { first: {}, second: { size: 9 } } }), "(40 9)")
    assert.equal(setting(), "off")
    assert.equal(setting(null), "off")
    assert.equal(setting({}), "black")
    assert.equal(setting({ color: "red" }), "red")
  })

  test(runtime + " a default never hides a wrong value", () => {
    const { card, cards, pickInt, rule, shape, shapes, wrap } = api()
    for (const [call, message] of [
      [() => rule(null), "Pass a number for argument `width`."],
      [() => rule("3"), "Pass a number for argument `width`."],
      [() => rule(none, 1), "Pass a string for argument `mark`."],
      [() => wrap(text, null), "Pass an object for argument `layout`."],
      [() => wrap(text, { width: null }), "Pass a number for argument `layout.width`."],
      [() => wrap(text, { width: "24" }), "Pass a number for argument `layout.width`."],
      [() => card({}), "Pass an own property for argument `value.title`."],
      [() => card({ title: "a", at: none }), "Pass a bigint for argument `value.at`."],
      [
        () => card({ title: "a", at: 1n, edge: { color: 1 } }),
        "Pass a string for argument `value.edge.color`.",
      ],
      [
        () => cards([{ title: "a", at: 1n, edge: null }]),
        "Pass an object for argument `values.0.edge`.",
      ],
      [
        () => shape({ tag: "Pair", value: { first: {} } }),
        "Pass an own property for argument `value.value.second`.",
      ],
      [() => pickInt(none), "Pass a number for argument `value`."],
      // An inherited property would get lost if it counted as a missing one.
      [
        () => wrap(text, Object.create({ width: 24 })),
        "Pass an own property for argument `layout.width`.",
      ],
      [
        () => cards([{ title: "a", at: 1n, edge: Object.create({ size: 1 }) }]),
        "Pass an own property for argument `values.0.edge.size`.",
      ],
    ])
      assert.throws(call, { name: "TypeError", code: "ERR_INVALID_ARG_TYPE", message })
    for (const call of [
      () => rule(-1),
      () => wrap(text, { width: 1.5 }),
      () => wrap(text, { limit: 2 ** 32 }),
      () => card({ title: "a", at: 1n, fit: "Fill" }),
      () => shapes([{ tag: "Box", value: { size: -1 } }]),
    ])
      assert.throws(call, { name: "RangeError", code: "ERR_OUT_OF_RANGE" })
    for (const [call, message] of [
      [() => wrap(), "Expected 1 to 2 arguments, received 0."],
      [() => wrap(text, {}, 1), "Expected 1 to 2 arguments, received 3."],
      [() => shape(none, none), "Expected 0 to 1 argument, received 2."],
      [() => api().apply((value) => value), "Expected 2 arguments, received 1."],
    ])
      assert.throws(call, { name: "TypeError", code: "ERR_INVALID_ARG_COUNT", message })
    const error = new RangeError("mine")
    assert.throws(
      () =>
        wrap(text, {
          get width() {
            throw error
          },
        }),
      (thrown) => thrown === error,
    )
  })

  test(runtime + " each property is read once and a null prototype works", () => {
    const { card, wrap } = api()
    const reads = []
    const values = { title: "a", at: 1n, note: none, fit: "Contain" }
    const proxy = new Proxy(values, {
      get(target, key) {
        reads.push(key)
        return target[key]
      },
    })
    assert.equal(card(proxy), "- 1 a 40 red Fit.Contain 1")
    assert.deepEqual(reads, ["title", "at", "note", "fit"])
    assert.deepEqual(wrap(text, { __proto__: null }), wrap(text))
    assert.deepEqual(wrap(text, { __proto__: null, limit: 0 }), [])
  })

  test(runtime + " buffers, callbacks and failures follow the chosen branch", () => {
    const { apply, bytes, checked, extend, fill, limited, view } = api()
    const data = Uint8Array.of(10, 20, 30, 40)
    for (const read of [bytes, view]) {
      assert.deepEqual([...read()], [2, 3])
      assert.deepEqual([...read(none, 0n)], [1, 2, 3])
      assert.deepEqual([...read(data)], [20, 30, 40])
      assert.deepEqual([...read(data.subarray(1, 3), 0n)], [20, 30])
      assert.deepEqual([...read(new Uint8Array(1))], [])
    }
    assert.deepEqual([...extend()], [1, 2, 3])
    assert.deepEqual([...extend()], [1, 2, 3])
    assert.deepEqual([...extend(data, 1)], [10, 20, 30, 40, 1])
    assert.deepEqual([...extend(new Uint8Array(0))], [3])
    const target = new Uint8Array(4)
    fill(target.subarray(1, 3))
    assert.deepEqual([...target], [0, 255, 255, 0])
    fill(target, 1)
    assert.deepEqual([...target], [1, 1, 1, 1])
    assert.throws(() => fill(none, 1), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(
      apply(none, (value) => value + 1),
      21,
    )
    assert.equal(
      apply(1, (value) => value + 1),
      2,
    )
    assert.equal(checked(9), 9)
    assert.equal(checked(10, 10), 10)
    assert.throws(() => checked(10), { code: "ERR_BLOOD_RESULT", message: "Choose at most 9." })
    assert.throws(() => checked(1, 0), { code: "ERR_BLOOD_RESULT", message: "Choose at most 0." })
    assert.equal(limited(10, 10), 10)
    assert.throws(() => limited(10), { code: "ERR_BLOOD_RESULT", message: /most: 9/ })
    assert.throws(() => limited(1, 0), { code: "ERR_BLOOD_RESULT", message: /most: 0/ })
  })

  test(runtime + " constructors, methods and externals take defaults", () => {
    const { Meter, Tank } = api()
    const meter = new Meter()
    assert.equal(meter.add(), 12)
    assert.equal(meter.add(none), 17)
    assert.equal(meter.add(3), 20)
    assert.equal(new Meter(1, meter).add(0), 21)
    assert.equal(new Meter(none, meter).add(0), 27)
    assert.equal(new Meter(none, none).add(0), 7)
    assert.equal(new Meter(none, null).add(0), 7)
    assert.throws(() => new Meter(1, {}), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => new Meter(1, null, 3), { code: "ERR_INVALID_ARG_COUNT" })
    assert.equal(Meter.sum(Int32Array.of(1, 2)), 6)
    assert.equal(Meter.sum(Int32Array.of(1, 2), 1), 3)
    assert.throws(() => Meter.sum(), { code: "ERR_INVALID_ARG_COUNT" })
    const tank = Tank()
    assert.equal(Tank.pour(tank), 3)
    assert.equal(Tank.pour(tank, 1), 4)
    assert.equal(Tank.pour(tank, none, true), 8)
    assert.equal(Tank.pour(Tank(9), 1, true), 11)
    assert.throws(() => Tank.pour(), { code: "ERR_INVALID_ARG_COUNT" })
    meter.dispose()
    assert.throws(() => new Meter(1, meter), { code: "ERR_BLOOD_DISPOSED" })
  })
}

test("workers, schedulers and awaited callbacks take defaults before an AbortSignal", async () => {
  const { Meter, later, scale, visit } = native
  const value = { title: "a", at: 1n }
  const line = "- 1 a 40 red Fit.Cover 1"
  const signal = new AbortController().signal
  assert.equal(await later(value), `${line};${line};`)
  assert.equal(await later(value, 1), line + ";")
  assert.equal(await later(value, none, "|"), `${line}|${line}|`)
  assert.equal(await later(value, 1, "|", signal), line + "|")
  assert.equal(await later(value, none, none, signal), await later(value))
  const changed = { ...value, edge: { size: 1 } }
  const pending = later(changed, 1)
  changed.edge.size = 2
  changed.tags = []
  assert.equal(await pending, "- 1 a 1 black Fit.Cover 1;")
  for (const call of [
    () => later(value, none, none, AbortSignal.abort()),
    () => visit(none, (n) => n, AbortSignal.abort()),
    () => scale(Float64Array.of(1), none, AbortSignal.abort()),
  ])
    await assert.rejects(async () => call(), { code: "ERR_BLOOD_CANCELLED" })
  await assert.rejects(async () => later(value, signal), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(async () => later(), {
    code: "ERR_INVALID_ARG_COUNT",
    message: "Expected 1 to 3 arguments, received 0.",
  })
  await assert.rejects(async () => later(value, 1, "", signal, 1), {
    code: "ERR_INVALID_ARG_COUNT",
  })
  assert.equal(await visit(none, async (n) => n + 1), 6)
  assert.equal(await visit(1, (n) => n + 1), 3)
  assert.deepEqual([...(await scale(Float64Array.of(1, 2)))], [2, 4])
  assert.deepEqual([...(await scale(Float64Array.of(1, 2), 3))], [3, 6])
  const meter = new Meter(1)
  assert.equal(await meter.slow(), 6)
  assert.equal(await meter.slow(none, signal), 11)
  assert.equal(await meter.slow(1), 12)
})

test("loaders, source imports and strict TypeScript see optional values", async () => {
  const esm = await import(pathToFileURL(output.esm))
  assert.equal(esm.rule(none, "=").length, 40)
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { rule, wrap } from ${JSON.stringify(pathToFileURL(entry).href)}
assert.equal(rule(2), "--")
assert.equal(wrap("a b", { width: 2 }).length, 2)
`,
  ])
  assert.equal(generateTypes({ entry }), readFileSync(output.types, "utf8"))
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Meter, Tank, apply, card, closed, complete, later, pickInt, rule, setting, shapes, visit, wrap, type $Card, type Card, type Layout, type Shape } from "./native/index.js"
import { instantiate } from "./web/index.js"
const layout: Layout = { width: 1 }
const lines: string[] = [...wrap("a"), ...wrap("a", {}), ...wrap("a", layout), ...wrap("a", { width: undefined, limit: null })]
rule(); rule(1); rule(1, "="); rule(undefined, "=")
const least: Card = { title: "a", at: 1n, edge: {} }
const filled: $Card = complete(least)
const size: number = filled.edge.size
const note: string | null = filled.note
const again: Card = filled
const promise: Promise<string> = later(again, undefined, undefined, new AbortController().signal)
apply(undefined, (n) => n + 1); apply(1, (n: number) => n)
visit(undefined, async (n) => n)
const shape: Shape = { tag: "Pair", value: { first: {}, second: { size: 1 } } }
shapes([shape, { tag: "Box", value: {} }])
setting(); setting({}); setting(null); setting("a")
new Meter(); new Meter(1); new Meter(undefined, new Meter()).add()
Tank.pour(Tank(), undefined, true)
pickInt(1); pickInt(1, null)
closed(undefined, 1)
const web = await instantiate(new Uint8Array())
web.rule(undefined, "="); web.wrap("a", { limit: 1 }); new web.Meter().add()
const webSize: number = web.complete({ title: "a", at: 1n }).edge.size
// @ts-expect-error A required argument cannot be left out.
wrap()
// @ts-expect-error A default does not accept null.
rule(null)
// @ts-expect-error A required property cannot be left out.
card({ title: "a" })
// @ts-expect-error A misspelled property is an error.
wrap("a", { witdh: 1 })
// @ts-expect-error A callback has no default.
apply(1)
// @ts-expect-error A result has every property.
const wrong: $Card = least
// @ts-expect-error A payload keeps its properties.
shapes([{ tag: "Pair", value: { first: {} } }])
`,
  )
  for (const exact of [[], ["--exactOptionalPropertyTypes", "--noUncheckedIndexedAccess"]])
    execFileSync(
      process.execPath,
      [
        require.resolve("typescript/bin/tsc"),
        "--strict",
        ...exact,
        "--noEmit",
        "--module",
        "nodenext",
        "--target",
        "esnext",
        "consumer.mts",
      ],
      { cwd: dir, stdio: "inherit" },
    )
})

test("a default can name a constant from another file of the package", () => {
  const root = join(dir, "package")
  mkdirSync(root)
  writeFileSync(join(root, "package.blood"), 'Package { name: "sizes", caps: [] }\n')
  writeFileSync(
    join(root, "limits.blood"),
    "namespace sizes\n\nconst SMALL: u32 = 3\nconst LARGE: u32 = 9\n",
  )
  const api = join(root, "api.blood")
  writeFileSync(
    api,
    "namespace sizes\n\npub fn clamp(value: u32, least: u32 = SMALL, most: u32 = LARGE) -> u32 { if value < least { least } else if value > most { most } else { value } }\n",
  )
  const { clamp } = require(build({ entry: api, outDir: join(dir, "sizes") }).binary)
  assert.deepEqual([clamp(1), clamp(10), clamp(1, 0), clamp(10, none, 20)], [3, 9, 1, 10])
})

test("a default that JavaScript has to supply is refused at its source line", () => {
  const parse = (declaration) => parseModule("namespace bad\n" + declaration, "bad.blood")
  const only =
    /bad\.blood:\d+:\d+: Remove the default of 'a'\. Only JavaScript can supply this value\./
  const slot = "/// @js opaque\npub struct JSValue { pub slot: u64 }\n"
  const owner = "pub struct K { priv n: u32 }\npub fn K.new() -> K { K { n: 1 } }\n"
  for (const declaration of [
    slot + "pub fn f(a: JSValue = JSValue { slot: 0 }) { }",
    slot + "pub struct R { pub a: JSValue = JSValue { slot: 0 } }\npub fn f(r: R) { }",
    owner + "pub fn f(mut a: K = make()) { }",
    "pub fn f(mut a: [u8] = [1]) { }",
    "pub fn f(a: i32 -> i32 = twice) { }",
  ])
    assert.throws(() => parse(declaration), only, declaration)
  for (const type of ["K", "Option<K>"])
    assert.throws(
      () => parse(`${owner}pub fn f(a: ${type} = make()) { }`),
      /bad\.blood:4:\d+: Use `\.None` as the default of 'a'\./,
    )
  assert.throws(
    () =>
      parse(
        "pub struct K { priv n: u32 }\npub fn K.new() -> K { K { n: 1 } }\n/// @js get name=n\npub fn K.n(k: K) -> u32 { k.n }\n/// @js set name=n\npub fn K.set_n(mut k: K, n: u32 = 1) { k.n = n }",
      ),
    /A setter needs a mutable receiver and one value/,
  )
  // Blood checks the other defaults and names the place in the source.
  const wrong = join(dir, "wrong.blood")
  writeFileSync(wrong, 'namespace wrong\n\npub fn f(a: u32 = "3", b: u32 = 1) -> u32 { a + b }\n')
  assert.throws(() => build({ entry: wrong, outDir: join(dir, "wrong") }), {
    code: "ERR_BLOOD_BUILD",
    message: /expected `u32`, found `str`.* at entry\.blood:3:19/,
  })
})

test("a default can use private names in every position", async () => {
  const source = `namespace secret

priv const SIZE: u32 = 3
priv const TABLE: [u8] = [1, 2, 3]
priv fn twice<T: Clone>(value: T) -> Vec<T> { [value.clone(), value.clone()] }
priv fn next(value: u32) -> u32 { value + 1 }
priv fn table(key: str) -> Map<str, u32> {
    let values = Map.new<str, u32>()
    values.insert(key.clone(), SIZE)
    values
}

pub struct Edge { pub size: u32 = SIZE, pub at: Option<u32> = .None }

pub fn sizes(
    a: u32 = next(SIZE), // The first of several.
    b: Vec<u32> = twice(
        SIZE, // A comment inside a default.
    ),
    c: Map<
        str, // A comment inside a type.
        u32
    > = table("a"),
    d: Edge = .{ at: .Some(SIZE) },
    e: u32 = SIZE,
) -> str { "$a \${b.len()} \${c.get("a") catch { _ => 0u32 }} \${d.size} \${d.at ?? 0} $e" }
pub fn part(data: [u8] = TABLE, start: u64 = 1) -> [u8] { data[start..] }
/// @js types=i32 name=countInts
/// @js types=str name=countTexts
pub fn count<T: Clone>(first: Vec<T> = Vec.new<T>(), second: Option<T> = .None) -> u64 {
    first.len() + if second is .Some(_) { 1u64 } else { 0 }
}
pub struct Meter { priv total: u32 }
pub fn Meter.new(total: u32 = SIZE, other: Option<Meter> = .None, more: u32 = SIZE) -> Meter {
    Meter { total: total + more + match other { .Some(meter) => meter.total, .None => 0 } }
}
pub fn Meter.add(mut meter: Meter, amount: u32 = SIZE, times: u32 = next(1)) -> u32 {
    meter.total += amount * times
    meter.total
}`
  const root = join(dir, "private")
  mkdirSync(join(root, "src"), { recursive: true })
  const alone = join(dir, "secret.blood")
  writeFileSync(alone, source)
  // The bridge of a package is a package of its own.
  const member = join(root, "src/secret.blood")
  writeFileSync(join(root, "package.blood"), 'Package { name: "private", src: "src", caps: [] }\n')
  writeFileSync(member, source)
  const wasm = buildWasm({ entry: alone, outDir: join(dir, "secret-web") })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  for (const api of [
    require(build({ entry: alone, outDir: join(dir, "secret") }).binary),
    require(build({ entry: member, outDir: join(root, "dist") }).binary),
    await instantiate(readFileSync(wasm.binary)),
  ]) {
    assert.equal(api.sizes(), "4 2 3 3 3 3")
    assert.equal(api.sizes(1, Uint32Array.of(1), { a: 9 }, {}, 0), "1 1 9 3 0 0")
    assert.equal(api.sizes(none, none, {}, { size: 1 }), "4 2 0 1 0 3")
    assert.deepEqual([...api.part()], [2, 3])
    assert.deepEqual([...api.part(none, 0n)], [1, 2, 3])
    assert.deepEqual([...api.part(Uint8Array.of(7, 8))], [8])
    assert.equal(api.countInts(), 0n)
    assert.equal(api.countInts(none, 1), 1n)
    assert.equal(api.countTexts(["a", "b"], "c"), 3n)
    const meter = new api.Meter()
    assert.equal(meter.add(), 12)
    assert.equal(meter.add(none, 1), 15)
    assert.equal(new api.Meter(none, meter, 0).add(0), 18)
  }
  assert.equal(readFileSync(member, "utf8"), source)
})
