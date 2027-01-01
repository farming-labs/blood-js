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

const dir = mkdtempSync(join(tmpdir(), "blood-js-refined-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
// For each base type: a rule, values that satisfy it and values that do not.
const bases = {
  i8: ["self >= -3 && self != 0", [-3, 1, 127], [-4, 0, -128]],
  u8: ["self <= 100", [0, 100], [101, 255]],
  i16: ["self < 0", [-1, -32768], [0, 32767]],
  u16: ["self != 7", [0, 8, 65535], [7]],
  i32: ["self > -2147483648", [-2147483647, 2147483647], [-2147483648]],
  u32: ["self % 2 == 0", [0, 4294967294], [1, 4294967295]],
  i64: ["self > -10", [-9n, 9223372036854775807n], [-10n, -9223372036854775808n]],
  u64: ["self >= 10000000000", [10000000000n, 18446744073709551615n], [0n, 9999999999n]],
  f32: ["self <= 0.1", [Math.fround(0.1), -1.5, 0], [0.2, 3e38]],
  f64: ["self >= 0.0 && self <= 1.0", [0, 1, 0.1], [-Number.MIN_VALUE, 1.0000000000000002]],
  bool: ["self", [true], [false]],
}
const source =
  `namespace refined

priv const LIMIT: u32 = 90
priv fn divides(n: u32) -> bool { 100u32 % n == 0u32 }

/// A port that needs no special rights.
/// @js name=OpenPort
pub type Port = u16 where self >= 1024
/// A number that divides a hundred.
/// @deprecated Use a fraction.
pub type Divisor = u32 where divides(self) // a call, so zero traps
    && self < LIMIT
pub type Level = u8 where (
    self > 0 &&
    self < 11
)
impl std.Eq for Level {
    fn eq(a: Level, b: Level) -> bool { a.to_u32() == b.to_u32() }
}
impl std.Hash for Level {
    fn hash(level: Level) -> u64 { level.to_u64() }
}
${Object.entries(bases)
  .map(
    ([base, [rule]]) => `
pub type R_${base} = ${base} where ${rule}
pub fn echo_${base}(value: R_${base}) -> R_${base} { value }
pub fn maybe_${base}(value: Option<R_${base}>) -> Option<R_${base}> { value }
pub fn list_${base}(value: Vec<R_${base}>) -> Vec<R_${base}> { value.clone() }
`,
  )
  .join("")}
pub struct Server {
    pub port: Port = 8080,
    pub level: Level,
    pub backup: Option<Port>,
    pub ports: Map<str, Vec<Port>>,
}
pub enum Event { Open(Port), Moved { from: Port, to: Port }, Range(Port, Port), Idle }
pub struct Group { pub level: Level, pub groups: Vec<Group> = [] }
/// @js union
pub enum Setting { Name(str), Level(Level), Off }
/// @js error
@derive(Show)
pub enum Refused { Full(Level), Empty }
/// @js const
pub const TOP: Level = 10

pub fn server(value: Server) -> Server { value.clone() }
pub fn event(value: Event) -> Event { value.clone() }
pub fn group(value: Group) -> Group { value.clone() }
pub fn setting(value: Setting) -> Setting { value.clone() }
pub fn pairs(value: Vec<(Port, Option<Level>)>) -> Vec<(Port, Option<Level>)> { value.clone() }
pub fn levels(value: Set<Level>) -> Set<Level> { value.clone() }
pub fn split(by: Divisor) -> u32 { 100u32 / by }
pub fn sum(port: Port = 1024, level: Level = 1) -> u32 { port.to_u32() + level.to_u32() }
pub fn scale(mut values: [f64], by: Level) {
    let i = 0u64
    while i < values.len() {
        values[i] = values[i] * by.to_f64()
        i += 1u64
    }
}
/// @js types=Port
pub fn last<T: std.Clone>(values: Vec<T>) -> Option<T> {
    if values.len() == 0u64 { .None } else { .Some(values[values.len() - 1u64].clone()) }
}
pub fn admit(level: u8) -> Level fails { Refused } {
    if level == 0u8 { fail .Empty }
    if level > 10u8 { fail .Full(10) }
    Level(level)
}
// Blood holds memory of its own while the host checks the answer.
pub fn ask(port: Port, answer: Port -> Port) -> (str, Port) {
    let text = "port ".repeat(40)
    let next = answer(port)
    text.push("${"${next.to_u32()}"}")
    (text, next)
}
pub fn answers(level: Level, answer: (Level, str) -> Vec<Divisor>) -> str {
    let text = "a".repeat(40)
    for n in answer(level, "b") { text.push(" ${"${n.to_u64()}"}") }
    text
}
/// @js async
pub fn later(port: Port, levels: Vec<Level>) -> Option<Level> {
    if levels.len() == 0u64 { .None } else { .Some(levels[0]) }
}
/// @js await
pub fn wait(port: Port, answer: Port -> Divisor) -> Divisor { answer(port) }

/// @js class
pub struct Gauge { level: Level }
pub fn Gauge.new(level: Level = 1) -> Gauge { Gauge { level: level } }
/// @js get
pub fn Gauge.level(gauge: Gauge) -> Level { gauge.level }
/// @js set name=level
pub fn Gauge.set_level(mut gauge: Gauge, value: Level) { gauge.level = value }
/// @js iterator
pub fn Gauge.next(mut gauge: Gauge) -> Option<Level> {
    if gauge.level == 1 { return .None }
    gauge.level = Level(gauge.level - 1)
    .Some(gauge.level)
}
` +
  readFileSync(new URL("../examples/mixer.blood", import.meta.url), "utf8").replace(
    /^namespace \w+\s*/,
    "",
  )
const entry = join(dir, "refined.blood")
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

const message = (expected, path) => `Pass ${expected} for argument \`${path}\`.`
const refused = (expected, path) => ({
  name: "RangeError",
  code: "ERR_OUT_OF_RANGE",
  message: message(expected, path),
})
const port = "a valid OpenPort (`self >= 1024`)"
const level = "a valid Level (`(self > 0 && self < 11)`)"
const divisor = "a valid Divisor (`divides(self) && self < LIMIT`)"

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)
  // A callback that fails and a trap close their WebAssembly instance.
  const fresh = () => (runtime === "native" ? native : load())

  test(runtime + " checks a rule on every base type", () => {
    for (const [base, [rule, good, bad]] of Object.entries(bases)) {
      const [echo, maybe, list] = ["echo", "maybe", "list"].map((name) => api()[`${name}_${base}`])
      const expected = `a valid R_${base} (\`${rule}\`)`
      for (const value of good) {
        assert.equal(echo(value), value)
        assert.equal(maybe(value), value)
      }
      assert.deepEqual(list(good), good)
      assert.deepEqual(list([]), [])
      assert.equal(maybe(null), null)
      for (const value of bad) {
        assert.throws(() => echo(value), refused(expected, "value"))
        assert.throws(() => maybe(value), refused(expected, "value"))
        assert.throws(() => list([...good, value]), refused(expected, `value.${good.length}`))
      }
      // The base type comes first, and a rule never sees a value of another type.
      for (const value of ["1", {}, undefined]) {
        assert.throws(() => echo(value), { code: "ERR_INVALID_ARG_TYPE" })
        assert.throws(() => list([value]), { code: "ERR_INVALID_ARG_TYPE" })
      }
      if (base !== "bool")
        for (const value of base.endsWith("64") && base !== "f64" ? [2n ** 64n] : [NaN, Infinity])
          assert.throws(() => echo(value), { code: "ERR_OUT_OF_RANGE" })
    }
    assert.throws(() => api().list_u8(new Uint8Array(2)), { code: "ERR_INVALID_ARG_TYPE" })
  })

  test(runtime + " names the part of a value that breaks a rule", () => {
    const { event, group, levels, pairs, server, sum } = api()
    const value = { port: 1024, level: 3, backup: null, ports: { a: [65535], "": [] } }
    assert.deepEqual(server(value), value)
    assert.deepEqual(server({ ...value, port: undefined, backup: 2000 }), {
      ...value,
      port: 8080,
      backup: 2000,
    })
    for (const [change, expected, path] of [
      [{ port: 1023 }, port, "port"],
      [{ level: 0 }, level, "level"],
      [{ backup: 1 }, port, "backup"],
      [{ ports: { a: [1024], b: [1024, 9] } }, port, "ports.b.1"],
    ])
      assert.throws(() => server({ ...value, ...change }), refused(expected, "value." + path))

    for (const value of [
      { tag: "Open", value: 1024 },
      { tag: "Moved", value: { from: 1024, to: 1025 } },
      { tag: "Range", value: [1024, 1025] },
      { tag: "Idle" },
    ])
      assert.deepEqual(event(value), value)
    for (const [value, path] of [
      [{ tag: "Open", value: 0 }, "value.value"],
      [{ tag: "Moved", value: { from: 1024, to: 0 } }, "value.value.to"],
      [{ tag: "Range", value: [0, 1024] }, "value.value.0"],
    ])
      assert.throws(() => event(value), refused(port, path))

    const tree = { level: 1, groups: [{ level: 2, groups: [] }] }
    assert.deepEqual(group(tree), tree)
    assert.throws(
      () => group({ level: 1, groups: [{ level: 11 }] }),
      refused(level, "value.groups.0.level"),
    )
    const rows = [
      [1024, null],
      [1025, 10],
    ]
    assert.deepEqual(pairs(rows), rows)
    assert.throws(() => pairs([[1024, 11]]), refused(level, "value.0.1"))
    assert.deepEqual(levels(new Set([3, 1])), new Set([3, 1]))
    assert.throws(() => levels(new Set([3, 12])), refused(level, "value.1"))

    assert.equal(sum(), 1025)
    assert.equal(sum(undefined, 2), 1026)
    assert.equal(sum(2000), 2001)
    assert.throws(() => sum(1), refused(port, "port"))
    assert.throws(() => sum(undefined, 0), refused(level, "level"))
  })

  test(runtime + " supports constants, unions, generics, errors and slices", () => {
    const { TOP, admit, last, scale, setting } = api()
    assert.equal(TOP, 10)
    for (const value of ["a", 4, null]) assert.equal(setting(value), value)
    assert.throws(() => setting(0), refused(level, "value"))
    assert.throws(() => setting(true), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(last([1024, 1025]), 1025)
    assert.equal(last([]), null)
    assert.throws(() => last([1]), refused(port, "values.0"))
    assert.equal(admit(4), 4)
    assert.throws(() => admit(11), { code: "Full", value: 10, message: "Refused.Full { 0: 10 }" })
    const values = Float64Array.of(1, 2)
    scale(values, 3)
    assert.throws(() => scale(values, 11), refused(level, "by"))
    assert.deepEqual(values, Float64Array.of(3, 6))
  })

  test(runtime + " classes check their arguments and properties", () => {
    const { Gauge } = api()
    assert.equal(new Gauge().level, 1)
    assert.throws(() => new Gauge(0), refused(level, "level"))
    const gauge = new Gauge(4)
    assert.throws(() => (gauge.level = 11), refused(level, "value"))
    assert.equal(gauge.level, 4)
    gauge.level = 3
    assert.deepEqual([...gauge], [2, 1])
    gauge.dispose()
  })

  test(runtime + " checks what a callback returns", async () => {
    const { answers, ask } = api()
    assert.deepEqual(
      ask(1024, (n) => n + 1),
      ["port ".repeat(40) + "1025", 1025],
    )
    assert.equal(
      answers(3, (n, text) => (assert.deepEqual([n, text], [3, "b"]), [50, 20, 1])),
      "a".repeat(40) + " 50 20 1",
    )
    for (const [name, answer, expected, path] of [
      ["ask", () => 80, port, "callback result"],
      ["answers", () => [50, 3], divisor, "callback result.1"],
    ]) {
      const api = await fresh()
      assert.throws(() => api[name](name === "ask" ? 2000 : 2, answer), refused(expected, path))
    }
    assert.throws(() => ask(1, assert.fail), refused(port, "port"))
  })

  test(runtime + " reports a rule that traps", async () => {
    const trap = { code: "ERR_BLOOD_TRAP" }
    for (const call of [(api) => api.split(0), (api) => api.answers(1, () => [50, 0])]) {
      const api = await fresh()
      assert.equal(api.split(50), 2)
      assert.throws(() => call(api), trap)
      if (runtime === "native") assert.equal(api.split(50), 2)
      else assert.throws(() => api.split(50), { code: "ERR_BLOOD_CLOSED" })
    }
    // A getter can close the instance before the host checks the next rule.
    const api = await fresh()
    const value = {
      get port() {
        assert.throws(() => api.split(0), trap)
        return 1024
      },
      level: 1,
      backup: null,
      ports: {},
    }
    if (runtime === "native") assert.equal(api.server(value).port, 1024)
    else assert.throws(() => api.server(value), { code: "ERR_BLOOD_CLOSED" })
  })

  test(runtime + " runs the documented example", () => {
    const { fade, loudest } = api()
    const channels = [{ name: "lead" }, { name: "bass", volume: 0.5 }]
    assert.deepEqual(fade(channels, 0.5), [
      { name: "lead", volume: 0.5 },
      { name: "bass", volume: 0.25 },
    ])
    assert.equal(loudest(channels), "lead")
    assert.equal(loudest(channels.slice(1), 0.75), null)
    assert.throws(
      () => fade([{ name: "lead", volume: 3 }], 0.5),
      refused("a valid Volume (`self >= 0.0 && self <= 1.0`)", "channels.0.volume"),
    )
  })
}

test("workers check a rule before the call and after a callback", async () => {
  const { later, wait } = native
  assert.equal(await later(1024, [3, 4]), 3)
  assert.equal(await later(1024, []), null)
  await assert.rejects(async () => later(1, []), refused(port, "port"))
  await assert.rejects(async () => later(1024, [3, 0]), refused(level, "levels.1"))
  assert.equal(await wait(1024, async (n) => n - 974), 50)
  await assert.rejects(
    wait(1024, async () => 3),
    refused(divisor, "callback result"),
  )
  await assert.rejects(
    wait(1024, async () => 0),
    { code: "ERR_BLOOD_TRAP", message: /division_by_zero/ },
  )
  const calls = Array.from({ length: 200 }, (_, i) =>
    wait(1024 + i, async () => (i % 2 ? 3 : 25)).then(
      (value) => value,
      (error) => error.code,
    ),
  )
  assert.deepEqual(
    await Promise.all(calls),
    calls.map((_, i) => (i % 2 ? "ERR_OUT_OF_RANGE" : 25)),
  )
})

test("WebAssembly refuses a binary without the rule", async () => {
  const builds = ["u16", "u16 where self > 0"].map((type, i) => {
    const entry = join(dir, `plain${i}.blood`)
    const plain = type === "u16"
    writeFileSync(
      entry,
      `namespace plain\n${plain ? "" : `pub type P = ${type}\n`}pub fn echo(value: ${plain ? type : "P"}) -> u16 { value }\n`,
    )
    return buildWasm({ entry, outDir: join(dir, "plain" + i) })
  })
  const { instantiate } = await import(pathToFileURL(builds[1].esm))
  assert.equal((await instantiate(readFileSync(builds[1].binary))).echo(4), 4)
  const { echo } = await instantiate(readFileSync(builds[0].binary))
  assert.throws(() => echo(4), /Missing WebAssembly rule for P\. Load the matching \.wasm file\./)
})

test("declarations show the rule of a type", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  for (const text of [
    "/**\n * A port that needs no special rights.\n * Must satisfy `self >= 1024`.\n */\nexport type OpenPort = number\n",
    " * A number that divides a hundred.\n * Must satisfy `divides(self) && self < LIMIT`.\n * @deprecated Use a fraction.\n */\nexport type Divisor = number\n",
    " * Must satisfy `(self > 0 && self < 11)`.\n */\nexport type Level = number\n",
    "export type R_u64 = bigint\n",
    "export type R_bool = boolean\n",
    "export type Setting = string | Level | null\n",
    "export declare function maybe_bool(value: R_bool | null): R_bool | null\n",
    "export declare function list_i64(value: R_i64[]): R_i64[]\n",
    "export declare function sum(port?: OpenPort, level?: Level): number\n",
    "export declare function levels(value: globalThis.Set<Level>): globalThis.Set<Level>\n",
    "export declare function ask(port: OpenPort, answer: (arg0: OpenPort) => OpenPort): [string, OpenPort]\n",
    "export declare const TOP: Level\n",
    "  port?: OpenPort | undefined\n",
  ])
    assert.ok(types.includes(text), text)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Gauge, event, fade, list_u8, sum, type Event, type Level, type OpenPort, type Volume } from "./native/index.js"
import { instantiate } from "./web/index.js"
const port: OpenPort = 1024
const volume: Volume = 0.5
const quiet: number = fade([{ name: "lead" }], volume)[0]!.volume
const levels: Level[] = [...new Gauge(3)]
const opened: Event = event({ tag: "Open", value: port })
console.log(quiet, levels, opened, sum(port), list_u8([1]))
const api = await instantiate(new ArrayBuffer(0))
const sum2: number = api.sum(port)
// @ts-expect-error
sum("1024")
// @ts-expect-error
sum(1024n)
// @ts-expect-error
list_u8(new Uint8Array(1))
// @ts-expect-error
api.fade([{ name: "lead", volume: null }], sum2)
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("the rule ends where its declaration ends", () => {
  for (const [declaration, expected] of [
    ["u16 where self > 0", "self > 0"],
    ["u16\n    where self > 0", "self > 0"],
    ["\n    u16 where\n    self > 0", "self > 0"],
    ["u16 where self > 0\n    && self < 9", "self > 0 && self < 9"],
    ["u16 where self > 0 && // not zero\n    self < 9 // small", "self > 0 && self < 9"],
    ["u16 where (\n    self > 0 &&\n    fine(\n        self\n    )\n)", "(self > 0 && fine(self))"],
    ["u16 where(self > 0); pub type B = u8 where self > 1", "(self > 0)"],
    ["u16 where match self { 0 => false, _ => true }", "match self { 0 => false, _ => true }"],
    [
      "u16 where if self > 4 { self < 8 }\n  else { self == 1 }",
      "if self > 4 { self < 8 } else { self == 1 }",
    ],
    ["u16 where self\n    > 0\n@inline\npub fn g() { }", "self > 0"],
  ]) {
    const { functions } = parseModule(
      `namespace rules\npub type A = ${declaration}\npub fn f(a: A) { }`,
    )
    const { type } = functions.at(-1).params[0]
    assert.deepEqual([type.base, type.rule], ["u16", expected])
  }
})

test("mistakes with a rule fail at their source line", () => {
  const use = "\npub fn f(a: A) { }"
  for (const [text, line, message] of [
    [
      "pub type A = str where self.len > 0" + use,
      2,
      "Use a number or bool as the base of 'A'. Blood cannot tell whether a value of 'str' satisfies a rule.",
    ],
    [
      "pub type B = u8 where self > 1\npub type A = B where self > 2" + use,
      3,
      "Use a number or bool as the base of 'A'. Blood cannot tell whether a value of 'B' satisfies a rule.",
    ],
    [
      "pub type A = u64" + use,
      2,
      "Add a rule to 'A', as in `type A = u32 where self > 0`. Use the plain type for a value without one.",
    ],
    [
      "/// @js class\npub type A = u8 where self > 1" + use,
      3,
      "Use `@js class`, `@js portable`, `@js external` or `@js external portable` on a public struct.",
    ],
    [
      "/// @js number\npub type A = u8 where self > 1" + use,
      2,
      "Remove `@js number`. Only `name=` can stand above a type with a rule.",
    ],
    [
      "/// @js case=lowercase\npub type A = u8 where self > 1" + use,
      2,
      /^Use `\/\/\/ @js case=kebab-case` once, on a public enum\./,
    ],
    [
      "/// @js name=string\npub type A = u8 where self > 1" + use,
      2,
      "Use `/// @js name=PublicName` once, with a valid TypeScript name.",
    ],
    [
      "/// @js name=C\npub type A = u8 where self > 1\npub struct C { pub a: A }" + use,
      4,
      "Rename 'C'. 'A' is also 'C' in JavaScript.",
    ],
    [
      "pub type A = u8 where self > 1\npub type A = u8 where self > 2" + use,
      3,
      "Duplicate type 'A'.",
    ],
    [
      "/// @js name=C\npub type A = u8 where self > 1\npub fn f() { }",
      2,
      /^Nothing uses this `@js` line\./,
    ],
    [
      "pub type A = u8 where self > 1\npub fn f(a: [A]) { }",
      3,
      /^Use a numeric element type in a slice\./,
    ],
    [
      "pub type A = u8 where self > 1\npub fn f(a: Map<A, u8>) { }",
      3,
      "Use `str` keys in Map<str, T>.",
    ],
    [
      "pub type A = u8 where self > 1\n/// @js union\npub enum U { B(A), C(u16) }\npub fn f(u: U) { }",
      4,
      /^Use a distinct JavaScript type for 'U\.C' in this union\./,
    ],
    ["type A = u8 where self > 1" + use, 3, /^Unsupported parameter type 'A'\./],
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
