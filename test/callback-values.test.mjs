import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { threadId } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-callback-values-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)

// Each value goes from JavaScript to Blood, into the callback, back to Blood and out again.
const shapes = `
/// @js types=Reading name=reading
/// @js types=Step name=step
/// @js types=Level name=level
/// @js types=Code name=code
/// @js types=Id name=id
/// @js types=JSDate name=date
/// @js types=(u32,str) name=pair
/// @js types=Option<Point> name=point
/// @js types=Option<bool> name=flag
/// @js types=Option<Level> name=optionalLevel
/// @js types=Vec<f64> name=samples
/// @js types=Vec<Vec<str>> name=rows
/// @js types=Vec<Option<Point>> name=points
/// @js types=Option<Vec<Level>> name=levels
/// @js types=Map<str,Reading> name=readings
/// @js types=ArrayBuffer name=buffer
/// @js types=UTF16String name=units
pub fn apply<T: Clone>(value: T, f: T -> T) -> T { f(value) }
pub fn numbers(value: std.BTreeSet<u32>, f: std.BTreeSet<u32> -> std.BTreeSet<u32>) -> std.BTreeSet<u32> { f(value) }
pub fn json(value: std.json.Value, f: std.json.Value -> std.json.Value) -> std.json.Value { f(value) }
`
const source = `namespace calls
/// @js date
pub struct JSDate { pub milliseconds: i64 }
/// @js opaque
pub struct JSValue { pub slot: u64 }
/// @js reference
pub struct JSReference { pub slot: u64 }
/// @js arraybuffer
pub struct ArrayBuffer { pub bytes: Vec<u8> }
/// @js utf16
pub struct UTF16String { pub units: Vec<u16> }

pub struct Point { pub x: f64, pub y: f64 }
pub enum Level { Low, High }
/// @js enum number
pub enum Code {
    /// @js value=200
    Ok,
    /// @js value=404
    Missing,
}
/// @js union
pub enum Id { Number(f64), Text(str) }
pub struct Reading {
    pub id: u64
    pub at: JSDate
    pub label: Option<str>
    pub level: Level
    pub point: Point
    pub values: Vec<i16>
    /// @js name=content-type
    pub content_type: str
}
pub enum Step { Start, Move(Point), Jump(u32, str), Scan { readings: Vec<Reading>, last: Option<Level> } }
${shapes}
pub struct Options {
    pub label: str
    pub depth: u32 = 3
    pub tags: Vec<str> = std.Vec.new()
}
pub fn configure(ask: () -> Options) -> str {
    let options = ask()
    "\${options.label} \${options.depth} \${options.tags.len()}"
}
pub fn describe(tell: Options -> ()) { tell(Options { label: "defaults" }) }

pub fn views(f: ([f64], [i64], Vec<u16>, [u8]) -> Vec<i64>) -> i64 {
    let sum = 0i64
    for value in f([0.5, -2.0], [-1i64, 2], [7u16].to_vec(), [1u8, 2]) { sum += value }
    sum
}
pub struct Tagged { pub value: JSValue, pub reference: JSReference }
pub fn swap(x: JSValue, y: JSReference, f: (Tagged, JSReference) -> Tagged) -> Tagged {
    f(Tagged { value: x.clone(), reference: y.clone() }, y)
}
pub fn both(f: ((f64, f64)) -> f64) -> f64 { f((1.5, 2.0)) }
pub fn single(f: (f64) -> f64) -> f64 { f(1.5) }
pub struct Meter { priv total: f64 }
pub fn Meter.new() -> Meter { Meter { total: 0.0 } }
pub fn Meter.add(mut meter: Meter, next: Point -> Point) -> f64 {
    let p = next(Point { x: meter.total, y: 1.0 })
    meter.total += p.x * p.y
    meter.total
}
`
const workers = `
/// @js await
pub fn collect(names: Vec<str>, load: (str, Level) -> Reading) -> Vec<Reading> {
    let out = std.Vec.new<Reading>()
    for name in names { out.push(load(name.clone(), Level.High)) }
    out
}
/// @js async
pub fn locate(name: str, find: Option<str> -> Option<Point>) -> f64 {
    match find(.Some(name.clone())) { .Some(p) => p.x + p.y, .None => -1.0 }
}
`
const entry = join(dir, "calls.blood")
const workerEntry = join(dir, "workers.blood")
let native, instantiate
before(async () => {
  writeFileSync(entry, source)
  writeFileSync(workerEntry, source + workers)
  native = require(build({ entry: workerEntry, outDir: join(dir, "native") }).binary)
  const web = buildWasm({ entry, outDir: join(dir, "web") })
  const module = await import(pathToFileURL(web.esm))
  instantiate = () => module.instantiate(readFileSync(web.binary))
})

const at = new Date(1_700_000_000_123)
const reading = (id = 1n, label = null) => ({
  id,
  at,
  label,
  level: "High",
  point: { x: -0.5, y: 2 },
  values: Int16Array.of(-32768, 0, 32767),
  "content-type": "text/ሰላም",
})

for (const target of ["native", "web"]) {
  const load = () => (target === "native" ? native : instantiate())

  test(target + " passes every kind of value to a callback and back", async () => {
    const api = await load()
    const cases = {
      reading: [reading(), reading(2n ** 64n - 1n, "")],
      step: [
        { tag: "Start" },
        { tag: "Move", value: { x: 1, y: -0 } },
        { tag: "Jump", value: [7, "海"] },
        { tag: "Scan", value: { readings: [reading(), reading(3n, "c")], last: "Low" } },
        { tag: "Scan", value: { readings: [], last: null } },
      ],
      level: ["Low", "High"],
      code: [200, 404],
      id: [1.5, "one", ""],
      date: [at, new Date(-1)],
      pair: [[4294967295, "x\0y"]],
      point: [null, { x: 1, y: 2 }],
      flag: [null, true, false],
      optionalLevel: [null, "High"],
      samples: [new Float64Array(), Float64Array.of(-0, 1e300, 5e-324)],
      rows: [[], [[], ["a", ""], ["世界"]]],
      points: [[null, { x: 1, y: 2 }, null]],
      levels: [null, [], ["High", "Low"]],
      readings: [{}, { ["__proto__"]: reading(), "": reading(9n, "z") }],
      numbers: [new Set(), new Set([1, 2, 4294967295])],
      json: [null, { a: [1, { b: "c" }], d: false }],
      buffer: [new ArrayBuffer(0), Uint8Array.of(1, 255).buffer],
      units: ["", "\ud800x"],
    }
    for (const [name, values] of Object.entries(cases))
      for (const value of values) {
        let seen
        const other = values.at(-1)
        const result = api[name](value, (arg) => {
          seen = arg
          return other
        })
        assert.deepEqual(seen, value, name)
        assert.deepEqual(result, other, name)
      }
  })

  test(target + " lets a reply leave out defaults and completes the arguments", async () => {
    const api = await load()
    assert.equal(
      api.configure(() => ({ label: "a" })),
      "a 3 0",
    )
    assert.equal(
      api.configure(() => ({ label: "b", depth: undefined, tags: ["x", "y"] })),
      "b 3 2",
    )
    let options
    assert.equal(
      api.describe((value) => {
        options = value
      }),
      undefined,
    )
    assert.deepEqual(options, { label: "defaults", depth: 3, tags: [] })
  })

  test(target + " copies numeric slices and separates a tuple from two arguments", async () => {
    const api = await load()
    const kept = []
    const sum = api.views((...args) => {
      kept.push(...args)
      return BigInt64Array.of(40n, 2n)
    })
    assert.equal(sum, 42n)
    assert.deepEqual(kept.slice(0, 3), [
      Float64Array.of(0.5, -2),
      BigInt64Array.of(-1n, 2n),
      Uint16Array.of(7),
    ])
    assert.deepEqual([...kept[3]], [1, 2])
    assert.equal(
      api.both((...args) => {
        assert.deepEqual(args, [[1.5, 2]])
        return args[0][0] + args[0][1]
      }),
      3.5,
    )
    assert.equal(
      api.single((n) => n * 2),
      3,
    )
    const meter = new api.Meter()
    assert.equal(
      meter.add(({ x, y }) => ({ x: x + 2, y: y + 1 })),
      4,
    )
    assert.equal(
      meter.add(({ x, y }) => ({ x, y })),
      8,
    )
  })

  test(target + " keeps the identity of JavaScript values inside a record", async () => {
    const api = await load()
    const value = { self: null }
    value.self = value
    const symbol = Symbol("reply")
    const first = api.createReference(1)
    const second = api.createReference(2)
    const result = api.swap(value, first, (tagged, reference) => {
      assert.equal(tagged.value, value)
      assert.equal(tagged.reference, first)
      assert.equal(reference, first)
      return { value: symbol, reference: second }
    })
    assert.equal(result.value, symbol)
    assert.equal(result.reference, second)
    assert.equal(api.getReference(result.reference), 2)
  })

  test(target + " names the wrong part of a reply", async () => {
    const wrong = [
      ["reading", reading(), {}, "callback result.id", "ERR_INVALID_ARG_TYPE"],
      ["reading", reading(), null, "callback result", "ERR_INVALID_ARG_TYPE"],
      ["reading", reading(), undefined, "callback result", "ERR_INVALID_ARG_TYPE"],
      ["reading", reading(), { ...reading(), id: 1 }, "callback result.id", "ERR_INVALID_ARG_TYPE"],
      [
        "reading",
        reading(),
        { ...reading(), level: "Mid" },
        "callback result.level",
        "ERR_OUT_OF_RANGE",
      ],
      [
        "reading",
        reading(),
        { ...reading(), at: new Date(NaN) },
        "callback result.at",
        "ERR_OUT_OF_RANGE",
      ],
      [
        "step",
        { tag: "Start" },
        {
          tag: "Scan",
          value: { readings: [reading(), { ...reading(), values: [1] }], last: null },
        },
        "callback result.value.readings.1.values",
        "ERR_INVALID_ARG_TYPE",
      ],
      ["step", { tag: "Start" }, { tag: "Stop" }, "callback result.tag", "ERR_OUT_OF_RANGE"],
      ["level", "Low", "Mid", "callback result", "ERR_OUT_OF_RANGE"],
      ["code", 200, 201, "callback result", "ERR_OUT_OF_RANGE"],
      ["pair", [1, ""], [1], "callback result", "ERR_INVALID_ARG_TYPE"],
      ["pair", [1, ""], [-1, ""], "callback result.0", "ERR_OUT_OF_RANGE"],
      [
        "samples",
        new Float64Array(),
        new Float32Array(1),
        "callback result",
        "ERR_INVALID_ARG_TYPE",
      ],
      ["numbers", new Set(), [1], "callback result", "ERR_INVALID_ARG_TYPE"],
      ["readings", {}, { a: 1 }, "callback result.a", "ERR_INVALID_ARG_TYPE"],
      ["json", 1, { a: NaN }, "callback result", "ERR_INVALID_ARG_TYPE"],
      ["level", "Low", Promise.resolve("Low"), "callback result", "ERR_INVALID_ARG_TYPE"],
    ]
    for (const [name, value, reply, path, code] of wrong) {
      const api = await load()
      assert.throws(
        () => api[name](value, () => reply),
        (error) => error.code === code && error.message.includes(`\`${path}\``),
        `${name} ${path}`,
      )
    }
    if (target === "native")
      assert.equal(
        native.level("Low", () => "High"),
        "High",
      )
  })

  test(target + " rethrows what a getter of the reply throws", async () => {
    const problem = new Error("getter")
    const reply = {
      get x() {
        throw problem
      },
      y: 1,
    }
    const api = await load()
    assert.throws(
      () => api.point(null, () => reply),
      (error) => error === problem,
    )
  })
}

test("workers and awaited callbacks exchange records on the calling thread", async () => {
  const caller = threadId
  const names = ["a", "b"]
  const pending = native.collect(names, async (name, level) => {
    assert.equal(threadId, caller)
    assert.equal(level, "High")
    await new Promise((resolve) => setImmediate(resolve))
    return reading(BigInt(names.indexOf(name)), name)
  })
  assert.deepEqual(await pending, [reading(0n, "a"), reading(1n, "b")])
  assert.equal(await native.locate("x", (name) => ({ x: name.length, y: 1 })), 2)
  assert.equal(await native.locate("x", () => null), -1)
  await assert.rejects(
    native.collect(names, async () => ({ ...reading(), point: { x: 1 } })),
    { code: "ERR_INVALID_ARG_TYPE", message: /`callback result\.point\.y`/ },
  )
  await assert.rejects(
    native.locate("x", async () => null),
    { code: "ERR_INVALID_ARG_TYPE" },
  )
  const results = await Promise.all(
    Array.from({ length: 16 }, (_, i) => native.locate("x", () => ({ x: i, y: i }))),
  )
  assert.deepEqual(
    results,
    Array.from({ length: 16 }, (_, i) => i * 2),
  )
})

test("a getter of the reply can abort its own call or start another one", async () => {
  for (const promised of [false, true]) {
    const controller = new AbortController()
    const reply = {
      ...reading(),
      get label() {
        controller.abort()
        return "late"
      },
    }
    await assert.rejects(
      native.collect(
        ["a", "b"],
        () => (promised ? Promise.resolve(reply) : reply),
        controller.signal,
      ),
      { code: "ERR_BLOOD_CANCELLED" },
    )
    const nested = {
      get x() {
        return native.point(null, () => ({ x: 20, y: 0 })).x
      },
      y: 22,
    }
    assert.equal(await native.locate("x", () => nested), 42)
    assert.deepEqual(
      native.point(null, () => nested),
      { x: 20, y: 22 },
    )
  }
})

test("declarations describe both directions of a callback", () => {
  const types = generateTypes({ entry: workerEntry })
  assert.match(types, /configure\(ask: \(\) => Options\): string/)
  assert.match(types, /describe\(tell: \(arg0: \$Options\) => void\): void/)
  assert.match(types, /export interface \$Options \{\n {2}label: string\n {2}depth: number\n/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `import { both, collect, configure, describe, step, views, type Reading, type Step } from "./native/index.js"
import { instantiate } from "./web/index.js"
const next: Step = step({ tag: "Start" }, (value) => {
  if (value.tag === "Jump") return { tag: "Move", value: { x: value.value[0], y: 0 } }
  return value
})
configure(() => ({ label: "a" }))
describe((options) => { const depth: number = options.depth; return depth })
const readings: Promise<Reading[]> = collect(["a"], async (name, level) => {
  const known: "Low" | "High" = level
  return { id: 1n, at: new Date(), label: name, level: known, point: { x: 1, y: 2 }, values: new Int16Array(), "content-type": "" }
})
both(([x, y]) => x + y)
views((a, b, c, d) => BigInt64Array.of(b[0]!, BigInt(a.length + c.length + d.length)))
// @ts-expect-error A reply needs the fields without a default.
configure(() => ({ depth: 1 }))
// @ts-expect-error The reply must be one of the variants.
step({ tag: "Start" }, () => ({ tag: "Stop" }))
// @ts-expect-error A tuple is one argument.
both((x: number, y: number) => x + y)
const web = await instantiate(new Uint8Array())
// @ts-expect-error WebAssembly needs the reply at once.
web.configure(async () => ({ label: "a" }))
export { next, readings }
`,
  )
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      ..."--module nodenext --strict --noEmit --target es2022 --exactOptionalPropertyTypes".split(
        " ",
      ),
      "--noUncheckedIndexedAccess",
      "consumer.mts",
    ],
    { cwd: dir, stdio: "pipe" },
  )
})

test("types that cannot cross a callback fail at the parameter", () => {
  const types = `namespace refused
pub struct Counter { priv n: u32 }
pub fn Counter.new() -> Counter { Counter { n: 0 } }
/// @js path
pub struct FilePath { pub text: str }
/// @js error
@derive(std.Show)
pub enum Problem { Bad }
pub fn fail() -> Result<u32, Problem> { .Ok(1) }
`
  for (const [callback, message] of [
    ["Counter -> ()", /instead of 'Counter'/],
    ["() -> Counter", /instead of 'Counter'|'Counter' is a class/],
    ["(u32, Option<Counter>) -> ()", /'Counter' is a class|instead of 'Counter'/],
    ["Vec<Counter> -> ()", /'Counter' is a class/],
    ["FilePath -> ()", /Use str for a path in a callback/],
    ["() -> FilePath", /Use str for a path in a callback/],
    ["Problem -> ()", /'Problem' is an error/],
    ["() -> [u8]", /Use Vec<u8> for owned data/],
    ["Unknown -> ()", /Unsupported parameter type 'Unknown'/],
  ])
    assert.throws(
      () => parseModule(`${types}pub fn run(x: u32, f: ${callback}) {}`, "refused.blood"),
      (error) => message.test(error.message) && error.message.includes("refused.blood:10:"),
      callback,
    )
})

test("the example asks about each file", () => {
  const example = new URL("../examples/callbacks.blood", import.meta.url)
  const out = build({ entry: example.pathname, outDir: join(dir, "example") })
  const { plan } = require(out.binary)
  const names = plan(["a.txt", "b.tmp", "c.md"], ({ path, total }) => {
    if (path.endsWith(".tmp")) return { tag: "Skip" }
    if (path.endsWith(".md")) return { tag: "Rename", value: { to: `${total}.md` } }
    return { tag: "Keep" }
  })
  assert.deepEqual(names, ["a.txt", "3.md"])
})
