import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const root = realpathSync(mkdtempSync(join(tmpdir(), "blood-js-modules-")))
after(() => rmSync(root, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

const workspace = {
  "workspace.blood": 'Workspace { members: ["app", "lib/*"] }',
  "app/package.blood": `Package {
    // src: "elsewhere"
    name: "weather", caps: [], src: "src", unloaded: ["app/src/old"]
    deps: [Dep { name: "measure" }]
}`,
  "app/src/api.blood": `/// @js camelCase
namespace weather.api

pub fn echo(reading: weather.model.Reading) -> weather.model.Reading { reading.clone() }
pub fn by_name(list: Vec<weather.model.Reading>) -> Map<str, measure.Amount> {
    let out = Map.new<str, measure.Amount>()
    for reading in list { out.insert(reading.station_name.clone(), reading.amount.clone()) }
    out
}
pub fn event(event: weather.model.Event) -> Option<weather.model.Event> { .Some(event.clone()) }
pub fn kelvin(value: weather.units.Kelvin) -> weather.units.Kelvin { value }
pub fn options(options: Options, own: weather.api.Options) -> (Options, weather.api.Options) {
    (options.clone(), own.clone())
}
pub fn title(text: str = default_title(), options: Options = Options {}, limit: u32 = LIMIT) -> str {
    "$text \${options.title} $limit"
}
pub fn check(n: u32) -> u32 fails { weather.model.Fault } {
    if n == 0u32 { fail .Missing }
    if n == 1u32 { fail .TooHot(40.5) }
    n
}
pub fn checked(n: u32) -> Result<measure.Amount, weather.model.Plain> {
    if n == 0u32 { return .Err(.Gone) }
    .Ok(measure.Amount { value: 1.5 })
}
pub fn change(part: weather.model.Part, next: weather.model.Part -> Option<measure.Amount>) -> Option<measure.Amount> {
    next(part)
}
pub fn depth(part: weather.model.Part) -> u32 {
    if part.inner is .Some(next) { depth(next.view()) + 1u32 } else { 1u32 }
}
/// @js types=weather.model.Part name=lastPart
/// @js types=Options name=lastOptions
pub fn last<T: std.Clone>(items: Vec<T>) -> Option<T> {
    if items.len() == 0u64 { .None } else { .Some(items[items.len() - 1u64].clone()) }
}
pub fn Counter.new(total: u32) -> Counter { Counter { total } }
pub fn Counter.add(mut counter: weather.api.Counter, n: u32) -> u32 {
    counter.total += n
    counter.total
}
pub fn found(total: u32) -> weather.model.Found { weather.model.Found { counter: Counter { total }, name: "a" } }
/// @js const
pub const HALF: weather.units.Level = 0.5
`,
  // The same namespace in another file.
  "app/src/shared.blood": `namespace weather.api
pub struct Options { pub limit: u32 = LIMIT, pub title: str = "none" }
pub const LIMIT: u32 = 3
pub fn default_title() -> str { "text" }
/// Counts in Blood.
pub struct Counter { priv total: u32 }
`,
  "app/src/model.blood": `namespace weather.model

/// What a station measured.
pub struct Reading {
    pub station_name: str,
    /// How warm it was.
    pub amount: measure.Amount,
    pub at: JSDate,
    pub parts: Vec<Part> = Vec.new(),
}
pub struct Part { pub label: str, pub inner: Option<Box<Part>> = .None }
/// @js date
pub struct JSDate { pub milliseconds: i64 }
/// @js tag=type
pub enum Event { Rain { level: weather.units.Level }, Sun }
/// @js error
@derive(Show)
pub enum Fault { Missing, TooHot(f64) }
@derive(Show)
pub enum Plain { Gone }
pub struct Found { pub counter: weather.api.Counter, pub name: str }
// Nothing in the entry uses these settings.
/// @js name=Renamed
pub struct Other {
    /// @js name=x
    pub y: u32,
}

/// @js camelCase
namespace weather.units
/// Between 0 and 1.
pub type Level = f64 where self >= 0.0 && self <= 1.0
pub type Kelvin = f64 where self >= 0.0
`,
  "app/src/old/model.blood": "namespace weather.model\npub struct Reading { pub gone: bool }\n",
  "lib/measure/package.blood":
    'Package { name: "measure", caps: [], deps: [Dep { name: "scale" }] }',
  "lib/measure/lib.blood": `namespace measure
/// A value with its unit.
pub struct Amount { pub value: f64, pub unit: scale.Unit = .Celsius }
`,
  "lib/scale/package.blood": 'Package { name: "scale", caps: [] }',
  "lib/scale/lib.blood": `namespace scale
/// @js enum
/// @js case=lowercase
pub enum Unit { Celsius, Kelvin }
`,
}
const project = write(join(root, "project"), workspace)
const entry = join(project, "app/src/api.blood")
let native, web, output
before(async () => {
  output = build({ entry, outDir: join(root, "native"), release: true })
  native = require(output.binary)
  const wasm = buildWasm({ entry, outDir: join(root, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  web = await instantiate(readFileSync(wasm.binary))
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)
  const amount = { value: 2.5, unit: "kelvin" }
  const part = { label: "a", inner: { label: "b", inner: null } }

  test(runtime + " passes types from other files and packages", () => {
    const { byName, echo, event, kelvin, options } = api()
    const reading = { stationName: "Adama", amount, at: new Date(5), parts: [part] }
    assert.deepEqual(echo(reading), reading)
    assert.deepEqual(echo({ stationName: "b", amount: { value: 1 }, at: new Date(0) }), {
      stationName: "b",
      amount: { value: 1, unit: "celsius" },
      at: new Date(0),
      parts: [],
    })
    assert.deepEqual(byName([reading]), { Adama: amount })
    assert.deepEqual(event({ type: "Rain", level: 0.5 }), { type: "Rain", level: 0.5 })
    assert.equal(kelvin(3), 3)
    assert.deepEqual(options({ title: "a" }, { limit: 1 }), [
      { limit: 3, title: "a" },
      { limit: 1, title: "none" },
    ])
    assert.equal(api().HALF, 0.5)
    assert.deepEqual(api().Unit, { Celsius: "celsius", Kelvin: "kelvin" })
  })

  test(runtime + " checks the values of these types", () => {
    const { echo, event, kelvin } = api()
    assert.throws(() => echo({ stationName: "a", amount: { value: "1" }, at: new Date(0) }), {
      name: "TypeError",
      message: "Pass a number for argument `reading.amount.value`.",
    })
    assert.throws(() => kelvin(-1), {
      message: "Pass a valid Kelvin (`self >= 0.0`) for argument `value`.",
    })
    assert.throws(() => event({ type: "Rain", level: 2 }), { code: "ERR_OUT_OF_RANGE" })
  })

  test(runtime + " uses defaults, failures, generics and callbacks with them", () => {
    const { change, check, checked, depth, lastOptions, lastPart, title } = api()
    assert.equal(title(), "text none 3")
    assert.equal(title("a", { title: "b" }, 1), "a b 1")
    assert.equal(check(5), 5)
    assert.throws(() => check(0), { code: "Missing" })
    assert.throws(() => check(1), { code: "TooHot", value: 40.5 })
    assert.deepEqual(checked(1), { value: 1.5, unit: "celsius" })
    assert.throws(() => checked(0), { message: "Plain.Gone" })
    assert.deepEqual(lastPart([{ label: "x" }]), { label: "x", inner: null })
    assert.deepEqual(lastOptions([{}]), { limit: 3, title: "none" })
    assert.equal(depth(part), 2)
    const seen = []
    assert.deepEqual(
      change(part, (given) => (seen.push(given), amount)),
      amount,
    )
    assert.deepEqual(seen, [part])
  })

  test(runtime + " keeps a class in the entry and its struct in another file", () => {
    const { Counter, found } = api()
    const counter = new Counter(1)
    assert.equal(counter.add(2), 3)
    const { counter: other, name } = found(7)
    assert.equal(name, "a")
    assert.ok(other instanceof Counter)
    assert.equal(other.add(1), 8)
  })
}

test("declarations come from every file and need no compiler", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  const code = `import { generateTypes } from "@farming-labs/blood-js"
process.stdout.write(generateTypes({ entry: ${JSON.stringify(entry)} }))`
  const alone = execFileSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    env: { ...process.env, PATH: "", BLOOD_BIN: join(root, "missing") },
    encoding: "utf8",
  })
  assert.equal(alone, types)
  for (const text of [
    "/**\n * What a station measured.\n */\nexport interface Reading {\n  stationName: string\n  /**\n   * How warm it was.\n   */\n  amount: Amount\n  at: globalThis.Date\n  parts?: Part[] | undefined\n}\n",
    "/**\n * Between 0 and 1.\n * Must satisfy `self >= 0.0 && self <= 1.0`.\n */\nexport type Level = number\n",
    'export type Unit = "celsius" | "kelvin"\n',
    "/**\n * Counts in Blood.\n */\nexport declare class Counter {\n",
    "export declare function byName(list: Reading[]): { [key: string]: $Amount }\n",
    "export declare function lastOptions(items: Options[]): $Options | null\n",
  ])
    assert.ok(types.includes(text), text)
  assert.doesNotMatch(types, /weather|measure\.|scale\.|Renamed|gone/)
  assert.ok(output.sources.includes(join(project, "lib/scale/lib.blood")))
  writeFileSync(
    join(root, "consumer.mts"),
    `
import { Counter, HALF, Unit, byName, change, check, echo, found, lastPart, type Event, type Fault, type Reading } from "./native/index.js"
import { instantiate } from "./web/index.js"
const reading: Reading = { stationName: "a", amount: { value: 1, unit: Unit.Kelvin }, at: new Date() }
const unit: "celsius" | "kelvin" | undefined = byName([reading]).a?.unit
const label: string = echo(reading).parts[0]?.label ?? ""
const counter: Counter = found(1).counter
const value: number | undefined = change({ label }, (part) => ({ value: part.label.length }))?.value
const event: Event = { type: "Rain", level: HALF }
const inner = lastPart([{ label: unit ?? label, inner: { label } }])?.inner
try {
  check(counter.add(value ?? 1))
} catch (error) {
  const fault = error as Fault
  if (fault.code === "TooHot") console.log(fault.value.toFixed(), event, inner)
}
const api = await instantiate(new ArrayBuffer(0))
const other: InstanceType<typeof api.Counter> = api.found(1).counter
// @ts-expect-error
echo({ ...reading, amount: { value: 1, unit: "Kelvin" } })
// @ts-expect-error
api.echo({ stationName: "a", amount: { value: other.add(1) } })
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: root, stdio: "inherit" },
  )
})

test("a package without a workspace uses the types of its files", () => {
  const dir = write(join(root, "single"), {
    "package.blood": 'Package { name: "single", caps: [], unloaded: ["scripts/*.blood", "old"] }',
    "api.blood": "namespace single\npub fn size(box: Box) -> u32 { box.width }\n",
    "shapes/box.blood": "namespace single\npub struct Box { pub width: u32 }\n",
    "scripts/box.blood": "namespace single\npub struct Box { pub wrong: u32 }\n",
    "old/box.blood": "namespace single\npub struct Box { pub wrong: u32 }\n",
    "nested/package.blood": "broken",
    "nested/box.blood": "namespace single\npub struct Box { pub wrong: u32 }\n",
  })
  const { binary } = build({ entry: join(dir, "api.blood"), outDir: join(root, "single-out") })
  assert.equal(require(binary).size({ width: 4 }), 4)
})

test("mistakes name the file that contains them", () => {
  const manifest = 'Package { name: "bad", caps: [] }'
  const head = "namespace bad.api\n"
  const model = "namespace bad.model\n"
  let serial = 0
  for (const [files, at, message] of [
    [
      { "a.blood": head + "pub fn f(a: bad.model.Typo) { }", "b.blood": model },
      "a.blood:2:13",
      "Cannot find a public type 'bad.model.Typo'. Declare it in a package of this workspace.",
    ],
    [
      {
        "a.blood": head + "pub fn f(a: bad.model.A) { }",
        "b.blood": model + "priv struct A { a: u8 }",
      },
      "a.blood:2:13",
      /^Cannot find a public type 'bad\.model\.A'\./,
    ],
    [
      {
        "a.blood": head + "pub fn f(a: A) { }",
        "b.blood": model + "pub struct A { pub a: u8 }",
      },
      "a.blood:2:13",
      /^Unsupported parameter type 'A'\./,
    ],
    [
      {
        "a.blood": head + "pub fn f(a: bad.model.A) { }",
        "b.blood": model + "\npub struct A { a: u8 }",
      },
      "b.blood:3:16",
      "Expose every field of 'bad.model.A' with pub. For a class, also put `/// @js export bad.model` above the namespace of the entry.",
    ],
    [
      {
        "a.blood": head + "pub fn f() -> bad.model.A { bad.model.A.new() }",
        "b.blood": model + "/// @js class\npub struct A { a: u8 }",
      },
      "b.blood:3:14",
      "Put `/// @js export bad.model` above the namespace of the entry. 'bad.model.A' needs the functions of this file as its methods.",
    ],
    [
      {
        "a.blood": head + "pub struct A { pub a: u8 }\npub fn f(a: bad.model.A) { }",
        "b.blood": model + "pub struct A { pub a: u8 }",
      },
      "b.blood:2:14",
      "Rename 'bad.model.A' with `name=`. 'A' is also 'A' in JavaScript.",
    ],
    [
      {
        "a.blood":
          head +
          "/// @js date\npub struct JSDate { pub milliseconds: i64 }\npub fn f(a: bad.model.JSDate) { }",
        "b.blood": model + "/// @js date\npub struct JSDate { pub milliseconds: i64 }",
      },
      "b.blood:3:19",
      "Use 'JSDate' instead of 'bad.model.JSDate'. The exports need one type for each wrapper.",
    ],
    [
      {
        "a.blood": head + "pub fn f(a: bad.model.A) { }",
        "b.blood": model + "pub struct A { pub a: u8 }",
        "c.blood": model + "pub struct A { pub a: u8 }",
      },
      "a.blood:2:24",
      /^'bad\.model\.A' is declared in .*b\.blood and .*c\.blood\. Keep one of them\.$/,
    ],
    [
      {
        "a.blood": head + "pub fn f(a: bad.model.A) { }",
        "b.blood": model + "pub struct A {\n  /// @js nmae=x\n  pub a: u8\n}",
      },
      "b.blood:3:3",
      /^Use `\/\/\/ @js name=publicName` above 'a'/,
    ],
    [
      {
        "a.blood": head + "pub fn f(a: bad.model.A) { }",
        "b.blood": model + 'pub struct A { pub a: u8 }\npub const TEXT: str = "A',
      },
      "b.blood:3:23",
      "Unterminated literal. Close the quote.",
    ],
    [
      {
        "a.blood": head + "pub fn f(a: bad.model.A) { }",
        "b.blood": model + "pub struct A { pub a: bad.api.B }",
      },
      "b.blood:2:23",
      /^Cannot find a public type 'bad\.api\.B'\./,
    ],
  ]) {
    const dir = write(join(root, "bad" + serial++), { "package.blood": manifest, ...files })
    assert.throws(
      () => generateTypes({ entry: join(dir, "a.blood") }),
      (error) => {
        assert.ok(error.message.startsWith(join(dir, at) + ": "), error.message)
        const text = error.message.slice(join(dir, at).length + 2)
        if (typeof message === "string") assert.equal(text, message)
        else assert.match(text, message)
        return true
      },
    )
  }
})

test("other files only count inside a package, and packages only inside the workspace", () => {
  const files = {
    "a.blood": "namespace lone\npub fn f(a: lone.model.A) -> u8 { a.a }\n",
    "b.blood": "namespace lone.model\npub struct A { pub a: u8 }\n",
  }
  const alone = write(join(root, "alone"), files)
  assert.throws(() => generateTypes({ entry: join(alone, "a.blood") }), /Cannot find a public type/)
  const dir = write(join(root, "members"), {
    "app/package.blood": 'Package { name: "lone", caps: [] }',
    "app/a.blood": files["a.blood"],
    "lib/one/package.blood": 'Package { name: "one", caps: [] }',
    "lib/one/b.blood": files["b.blood"],
    "lib/one/two/package.blood": 'Package { name: "two", caps: [] }',
    "lib/one/two/b.blood": files["b.blood"].replace(/u8/, "str"),
  })
  const entry = join(dir, "app/a.blood")
  const field = (members) => {
    write(dir, { "workspace.blood": `Workspace { members: ${JSON.stringify(members)} }` })
    return /a: (\w+)/.exec(generateTypes({ entry }))[1]
  }
  assert.equal(field(["app", "lib/*"]), "number")
  assert.equal(field(["./app/", "lib/one/two"]), "string")
  assert.throws(() => field(["app"]), /Cannot find a public type 'lone\.model\.A'/)
  assert.throws(() => field(["app", "lib/**"]), /'lone\.model\.A' is declared in /)
  assert.throws(() => field(["app", "missing"]), { code: "ERR_BLOOD_PROJECT" })
})

test("types --watch follows the other files of a project", { timeout: 60_000 }, async (t) => {
  const dir = write(join(root, "watched"), {
    "package.blood": 'Package { name: "watched", caps: [] }',
    "api.blood": "namespace watched\npub fn f(a: watched.model.A) { }\n",
    "model.blood": "namespace watched.model\npub struct A { pub a: u8 }\n",
  })
  const child = spawn(process.execPath, [cli, "types", "api.blood", "--watch"], { cwd: dir })
  t.signal.addEventListener("abort", () => child.kill(), { once: true })
  const exit = once(child, "exit")
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function wrote() {
    for (;;) {
      const { done, value } = await output.next()
      assert.equal(done, false)
      if (value.startsWith("Wrote ")) return readFileSync(join(dir, "api.d.blood.ts"), "utf8")
    }
  }
  try {
    assert.match(await wrote(), /a: number/)
    const model = join(dir, "model.blood")
    writeFileSync(model + ".tmp", "namespace watched.model\npub struct A { pub a: str }\n")
    renameSync(model + ".tmp", model)
    assert.match(await wrote(), /a: string/)
  } finally {
    child.kill()
    await exit
  }
})
