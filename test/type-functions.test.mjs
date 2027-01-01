import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, collectArtifacts, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-type-functions-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
mkdirSync(join(dir, "src"))
writeFileSync(join(dir, "package.blood"), 'Package { name: "app", src: "src" }')
writeFileSync(
  join(dir, "src/shared.blood"),
  "namespace app.main\npub struct Shared { pub id: u32 }\n",
)
const entry = join(dir, "src/main.blood")
const source = `/// @js camelCase
namespace app.main

/// Only a name for its functions.
pub struct Util {}
/// Add two numbers.
pub fn Util.add_all(a: f64, b: f64 = 1.5) -> f64 { a + b }
pub fn Util.name(text: str) -> str { "name $text" }

/// A place on the map.
/// @js name=Place
pub struct Point { pub x: f64, pub y: f64 }
pub fn Point.length(p: Point) -> f64 { (p.x * p.x + p.y * p.y).sqrt() }
/// @js name=default
pub fn Point.origin() -> Point { Point { x: 0.0, y: 0.0 } }
pub fn Point.check(p: Point) -> Point fails { Fault } {
    if p.x < 0.0 { fail .Outside(p.x) }
    p.clone()
}
pub fn Point.each(points: Vec<Point>, map: Point -> Point) -> Vec<Point> {
    let out = Vec.new<Point>()
    for p in points { out.push(map(p)) }
    out
}
pub fn Point.scale(mut values: [f64], by: f64) { for i in 0u64..values.len { values[i] *= by } }
pub fn Point.keep(move bytes: Vec<u8>) -> Vec<u8> {
    bytes.push(7)
    move bytes
}
pub fn Point.count(counter: Counter, n: u32) -> Counter { Counter { n: counter.n + n } }

/// @js error
@derive(Show)
pub enum Fault { Outside(f64), Closed }
pub fn Fault.codes() -> Vec<str> { ["Outside", "Closed"] }

/// @js enum
pub enum Color {
    /// Like blood.
    Red,
    Green,
}
pub fn Color.new() -> Color { .Red }
pub fn Color.r#match(color: Color) -> bool { color is .Green }
/// @js types=i32 name=firstNumber
/// @js types=str name=firstText
pub fn Color.first<T: Clone>(items: Vec<T>) -> T { items[0].clone() }
/// @js enum number
pub enum Level { Low, High }
pub fn Level.next(level: Level) -> Level { if level is .Low { .High } else { .Low } }

pub enum Shape { Circle(f64), Square { side: f64 } }
pub fn Shape.area(shape: Shape) -> f64 {
    match shape {
        .Circle(r) => r * r * 3.0,
        .Square { side } => side * side,
    }
}
pub type Port = u16 where self >= 1024
pub fn Port.parse(text: str) -> Option<Port> { if text == "80" { .None } else { .Some(8080) } }
pub fn Shared.describe(shared: Shared) -> str { "#\${shared.id}" }

/// @js class
pub struct Counter { priv n: u32 }
pub fn Counter.start() -> Counter { Counter { n: 1 } }
pub fn Counter.value(counter: Counter) -> u32 { counter.n }
pub fn add_all(a: u32) -> u32 { a }
`
writeFileSync(entry, source)
const types = ["Util", "Place", "Fault", "Color", "Level", "Shape", "Port", "Shared"]

let native, web, output
before(async () => {
  const sources = { entry, outDir: join(dir, "web"), release: true }
  const wasm = buildWasm(sources)
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  writeFileSync(
    entry,
    source +
      `
/// @js async
pub fn Point.total(points: Vec<Point>) -> f64 fails { Fault } {
    let sum = 0.0
    for p in points { sum += p.x }
    if sum < 0.0 { fail .Closed }
    sum
}
`,
  )
  output = build({ ...sources, outDir: join(dir, "native") })
  native = require(output.binary)
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " exports the functions of a type on an object", () => {
    const { Fault, Place, Port, Shape, Shared, Util, addAll } = api()
    assert.equal(Util.addAll(1), 2.5)
    assert.equal(Util.addAll(1, 2), 3)
    assert.equal(addAll(3), 3)
    assert.equal(Util.name("x"), "name x")
    assert.equal(Place.length({ x: 3, y: 4 }), 5)
    assert.deepEqual(Place.default(), { x: 0, y: 0 })
    assert.deepEqual(
      Place.each([{ x: 1, y: 2 }], ({ x, y }) => ({ x: y, y: x })),
      [{ x: 2, y: 1 }],
    )
    assert.deepEqual(Fault.codes(), ["Outside", "Closed"])
    assert.equal(Shape.area({ tag: "Square", value: { side: 3 } }), 9)
    assert.deepEqual([Port.parse("80"), Port.parse("1")], [null, 8080])
    assert.equal(Shared.describe({ id: 7 }), "#7")
    const { length } = Place
    assert.equal(length({ x: 0, y: 2 }), 2)
  })

  test(runtime + " treats them like any other function", () => {
    const { Counter, Place } = api()
    const values = Float64Array.of(1, 2)
    assert.equal(Place.scale(values, 2), undefined)
    assert.deepEqual(values, Float64Array.of(2, 4))
    assert.deepEqual([...Place.keep(Uint8Array.of(1))], [1, 7])
    const counter = Place.count(Counter.start(), 4)
    assert.ok(counter instanceof Counter)
    assert.equal(counter.value(), 5)
    counter.dispose()
    assert.throws(() => Place.count(counter, 1), { code: "ERR_BLOOD_DISPOSED" })
    assert.deepEqual(Place.check({ x: 1, y: 1 }), { x: 1, y: 1 })
    assert.throws(() => Place.check({ x: -1, y: 1 }), { code: "Outside", value: -1 })
    assert.throws(() => Place.length(), { code: "ERR_INVALID_ARG_COUNT" })
    assert.throws(() => Place.length({ x: 1 }), TypeError)
    assert.throws(() => Place.length({ x: 1, y: "2" }), TypeError)
  })

  test(runtime + " puts them beside the variants of an exported enum", () => {
    const { Color, Level } = api()
    assert.equal(Color.new(), Color.Red)
    assert.equal(Color.match(Color.Green), true)
    assert.equal(Color.firstNumber(Int32Array.of(5, 6)), 5)
    assert.equal(Color.firstText(["a", "b"]), "a")
    assert.equal(Level.next(Level.Low), Level.High)
    // A loop over the object only sees the variants.
    assert.deepEqual(Object.entries(Color), [
      ["Red", "Red"],
      ["Green", "Green"],
    ])
    assert.deepEqual(Object.values(Level), [0, 1])
    assert.throws(() => {
      Color.match = undefined
    }, TypeError)
  })

  test(runtime + " lists the functions of any other type", () => {
    const { Counter, Place, Util } = api()
    assert.deepEqual(Object.keys(Util), ["addAll", "name"])
    assert.equal(Object.hasOwn(Place, "origin"), false)
    assert.deepEqual(Object.getOwnPropertyDescriptor(Util, "name"), {
      value: Util.name,
      configurable: true,
      enumerable: true,
      writable: true,
    })
    assert.ok(Object.keys(api()).includes("Place"))
    assert.equal(Object.hasOwn(api(), "Point"), false)
    assert.equal(typeof Counter, "function")
  })
}

test("a worker runs the function of a type", async (t) => {
  const { Place } = native
  const result = Place.total([
    { x: 1, y: 0 },
    { x: 2, y: 0 },
  ])
  assert.ok(result instanceof Promise)
  assert.equal(await result, 3)
  await assert.rejects(Place.total([{ x: -1, y: 0 }]), { code: "Closed" })
  await assert.rejects(Place.total([], AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  const asked = generateTypes({ entry, async: ["Place.length"] })
  assert.match(asked, /length\(p: Place, \$signal\?: .*\): globalThis\.Promise<number>/)
  assert.throws(() => generateTypes({ entry, async: ["Place"] }), { code: "ERR_BLOOD_ASYNC" })
  await t.test("and the command line selects it", () => {
    const built = build({ entry, outDir: join(dir, "asked"), async: ["Place.length"] })
    assert.ok(require(built.binary).Place.length({ x: 3, y: 4 }) instanceof Promise)
  })
})

test("loaders, source imports and combined builds export each object once", async () => {
  assert.deepEqual(output.exports.toSorted(), [...types, "Counter", "addAll"].toSorted())
  const { bloodJs } = JSON.parse(readFileSync(join(output.outDir, "package.json"), "utf8"))
  assert.deepEqual(bloodJs.groups.Util, ["addAll", "name"])
  assert.deepEqual(Object.keys(bloodJs.groups).toSorted(), types.toSorted())
  const esm = await import(pathToFileURL(output.esm))
  const combined = collectArtifacts({ inputs: [output.outDir], outDir: join(dir, "combined") })
  for (const api of [require(output.cjs), esm, require(combined.cjs)]) {
    assert.equal(api.Place.length({ x: 3, y: 4 }), 5)
    assert.equal(api.Color.match(api.Color.Red), false)
  }
  const example = new URL("../examples/colors.blood", import.meta.url)
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { Color } from ${JSON.stringify(example.href)}
const red = Color.parse("#b91c1c")
assert.deepEqual(red, { red: 185, green: 28, blue: 28 })
assert.equal(Color.parse("red"), null)
assert.equal(Color.parse("#12345z"), null)
assert.equal(Color.toHex(Color.mix(red, { red: 255, green: 255, blue: 255 })), "#dc8e8e")
assert.equal(Color.toHex(Color.mix(red, { red: 1, green: 2, blue: 3 }, 1)), "#010203")
`,
  ])
})

test("a loader and the collector refuse a package whose functions do not match", () => {
  const input = join(dir, "tampered")
  cpSync(output.outDir, input, { recursive: true })
  const path = join(input, "package.json")
  const manifest = JSON.parse(readFileSync(path, "utf8"))
  for (const groups of [
    { Missing: ["a"] },
    { Util: [] },
    { Util: ["name", "name"] },
    { Util: ["a-b"] },
    { Util: [1] },
    { Util: "name" },
    {},
    ["Util"],
  ]) {
    const bloodJs = { ...manifest.bloodJs, groups }
    writeFileSync(path, JSON.stringify({ ...manifest, bloodJs }, null, 2) + "\n")
    assert.throws(() => collectArtifacts({ inputs: [input], outDir: join(dir, "invalid") }), {
      code: "ERR_BLOOD_ARTIFACT",
      message: /Invalid functions of a type/,
    })
  }
  const loader = join(input, "index.cjs")
  writeFileSync(loader, readFileSync(loader, "utf8").replace('"addAll","name"', '"missing"'))
  assert.throws(
    () => require(loader),
    (error) =>
      error.code === "ERR_BLOOD_BINARY" &&
      error.cause.message === "Missing native functions of Util.",
  )
})

test("declarations describe the objects with their documentation", () => {
  const types = generateTypes({ entry })
  assert.equal(readFileSync(output.types, "utf8"), types)
  const has = (text) => assert.ok(types.includes(text), text)
  has(`/**
 * Only a name for its functions.
 */
export declare const Util: {
  /**
   * Add two numbers.
   */
  addAll(a: number, b?: number): number
  name(text: string): string
}
`)
  // The documentation of a type stands above the type itself.
  has("/**\n * A place on the map.\n */\nexport interface Place {")
  has("}\nexport declare const Place: {\n  length(p: Place): number\n  default(): Place\n")
  has('  readonly Green: "Green"\n  "new"(): Color\n  match(color: Color): boolean\n')
  const web = readFileSync(join(dir, "web/index.d.ts"), "utf8")
  assert.match(web, /export interface Bindings \{[^]* \*\/\n {2}readonly Util: \{\n {4}\/\*\*/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Color, Counter, Fault, Level, Place, Port, Util, addAll } from "./native/index.js"
import { instantiate } from "./web/index.js"
const place: Place = { x: 1, y: 2 }
const sizes: number[] = [Place.length(place), Util.addAll(1), addAll(1)]
const first: Place = Place.default()
const total: Promise<number> = Place.total([place, first], AbortSignal.timeout(5))
const color: Color = Color.new()
const green: boolean = Color.match(Color.Green)
const level: Level = Level.next(Level.Low)
const port: Port | null = Port.parse("1")
const codes: string[] = Fault.codes()
const counter: Counter = Place.count(Counter.start(), 1)
const failed = (error: Fault) => (error.code === "Outside" ? error.value : 0)
const web = await instantiate(new Uint8Array())
const same: number = web.Place.length(place) + web.Util.addAll(1)
const other: Color = web.Color.new()
// @ts-expect-error A place has two fields.
Place.length({ x: 1 })
// @ts-expect-error JavaScript calls this function default.
Place.origin()
// @ts-expect-error This object has no constructor.
new Color()
export { codes, color, counter, failed, green, level, other, port, same, sizes, total }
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
      "--lib",
      "esnext,dom",
      "consumer.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})

test("a type without an object of its own fails at the source line", () => {
  const parse = (text) => parseModule("namespace bad\n" + text, "bad.blood")
  for (const [text, message] of [
    [
      "struct Hidden { a: u32 }\npub fn Hidden.make() -> u32 { 1 }",
      "3:8: Declare 'Hidden' as a public type without type parameters before exporting its functions.",
    ],
    [
      "pub struct Pair<T> { pub a: T }\npub fn Pair.size() -> u32 { 1 }",
      "3:8: Declare 'Pair' as a public type without type parameters before exporting its functions.",
    ],
    [
      "/// @js date\npub struct JSDate { pub milliseconds: i64 }\npub fn JSDate.now() -> u32 { 1 }",
      "4:8: Keep binding wrappers separate from exported classes.",
    ],
    [
      "pub struct Point { pub x: u32 }\npub fn Point.move_by(mut p: Point, x: u32) {}",
      "3:26: Use mut only on a class instance or a numeric slice such as mut bytes: [u8].",
    ],
    [
      "pub struct Point { pub x: u32 }\n/// @js get\npub fn Point.size(p: Point) -> u32 { 1 }",
      "4:8: Use get or set on an instance method.",
    ],
    [
      "pub struct Point { pub x: u32 }\n/// @js this\npub fn Point.size(p: Point) {}",
      "4:8: Use `@js this` on a class method that returns nothing. JavaScript gets its instance.",
    ],
    [
      "pub struct Point { pub x: u32 }\n/// @js iterator\npub fn Point.next(p: Point) -> Option<u32> { .None }",
      "4:8: Use `@js iterator` on a class method that takes only its receiver and returns Option<T>. JavaScript always calls it `next`.",
    ],
    [
      "pub struct Point { pub x: u32 }\npub fn Point.then() -> u32 { 1 }",
      "3:14: Rename 'then'. This name is reserved in JavaScript modules.",
    ],
    [
      "pub struct Point { pub x: u32 }\npub fn Point.a() -> u32 { 1 }\n/// @js name=a\npub fn Point.b() -> u32 { 1 }",
      "5:8: Duplicate export 'Point.a'. Rename one of them.",
    ],
    [
      "pub struct Point { pub x: u32 }\npub fn Point.a() -> u32 { 1 }\n/// @js name=Point\npub fn b() -> u32 { 1 }",
      "5:8: Rename 'Point'. The functions of 'Point' already use this export.",
    ],
    [
      "pub struct Point { pub x: u32 }\n/// @js const\npub const Point: u32 = 1\npub fn Point.a() -> u32 { 1 }",
      "4:11: Rename 'Point'. The functions of 'Point' already use this export.",
    ],
    [
      "/// @js enum\npub enum Color { Red }\n/// @js name=Red\npub fn Color.a() -> u32 { 1 }",
      "3:16: Rename the function 'Color.Red'. The object of this enum has a variant with the same name.",
    ],
    [
      "/// @js case=lowercase\npub enum Color { Red }\npub fn Color.a() -> u32 { 1 }",
      "2:1: Nothing uses this `@js` line. It can only rename a type, field or variant that an exported function or constant uses.",
    ],
  ])
    assert.throws(() => parse(text), { name: "SyntaxError", message: "bad.blood:" + message }, text)
  // Only a struct can have a constructor.
  const { classes, functions } = parse(
    "pub enum Color { Red }\npub fn Color.new() -> Color { .Red }\npub struct Point { priv x: u32 }\npub fn Point.new() -> Point { Point { x: 1 } }",
  )
  assert.deepEqual(classes, [{ kind: "class", name: "Point" }])
  assert.deepEqual(
    functions.map(({ name, member }) => [name, member?.kind]),
    [
      ["Color.new", undefined],
      ["Point.new", "new"],
    ],
  )
})
