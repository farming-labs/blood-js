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

const dir = mkdtempSync(join(tmpdir(), "blood-js-contracts-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/budget.blood", import.meta.url), "utf8") +
  `
priv const MOST: u32 = 9
priv fn even(n: u32) -> bool { n % 2 == 0 }
priv fn sorted(values: [f64]) -> bool {
    for i in 1u64..values.len {
        if values[i - 1] > values[i] { return false }
    }
    true
}

pub enum Mode { Fast, Slow { by: u32 } }
pub struct Point { pub x: f64, pub y: f64 = 1.0 }
pub struct Tree { pub name: str, pub children: Vec<Tree> }
pub type Port = u16 where self >= 1024
/// @js union
pub enum Key { Id(u32), Name(str) }
/// @js date
pub struct JSDate { pub milliseconds: i64 }
/// @js opaque
pub struct JSValue { pub slot: u64 }
/// @js utf16
pub struct UTF16String { pub units: Vec<u16> }

pub fn forms(n: u32, mode: Mode) -> u32
    requires even(n) // A private function.
        && n <= MOST
    requires mode is .Slow { by } && by > n
    requires (if n > 4 { n != 6 } else { true })
    ensures |r| r > n
    requires match n { 2 => false, _ => true }
    ensures { r => r < 100 }
    requires n != 0 || "{ //" == "}"
{ n + 1 }

pub fn all(
    flag: bool,
    text: str,
    big: i64,
    values: [f64],
    names: Vec<str>,
    at: Option<u32>,
    point: Point,
    points: Vec<Point>,
    table: Map<str, u32>,
    pair: (u32, str),
    boxed: Box<Point>,
    port: Port,
    tree: Tree,
    key: Key,
    when: JSDate,
    any: JSValue,
    units: UTF16String,
    json: std.json.Value,
    last: u32 = MOST,
) -> JSValue
    requires flag
    requires text.len > 1
    requires big < 0
    requires sorted(values) && values.len > 0
    requires names.len() == 2
    requires at is .Some(n) && n > 0
    requires point.x > point.y
    requires points.len() > 0 && points[0].x == 0.0
    requires table.len() > 0
    requires pair.0 > 0 && pair.1.len > 0
    requires boxed.view().x > 2.0
    requires port > 2000
    requires tree.children.len() > 0
    requires key is .Name(_)
    requires when.milliseconds > 0
    requires units.units.len() > 0
    requires json is .Null
    requires last < 10
{ any }

/// @js name=fillAll
pub fn fill(mut data: [u8], value: u8 = 7) requires data.len > 1 && value > 0 {
    for i in 0u64..data.len { data[i] = value }
}
pub fn extend(move data: Vec<u8> = [1, 2], value: u8 = 3) -> Vec<u8> requires data.len() < 4 {
    data.push(value)
    move data
}
/// @js external
pub fn tail(data: [u8], start: u64) -> [u8] requires start <= data.len { data[start..] }
/// @js external
pub fn zeros(n: u64) -> Vec<f64> requires n < 9 { Vec.filled(n, 0.0) }
pub fn newest(names: Vec<str>) -> str requires names.len() > 0 { names[names.len() - 1].clone() }
pub fn apply(n: i32 = 3, step: i32 -> i32) -> i32 requires n > 0 { step(n) }
/// @js types=i32 name=firstNumber
/// @js types=str name=firstText
pub fn first<T: Clone>(items: Vec<T>) -> T requires items.len() > 0 { items[0].clone() }

/// @js error
@derive(Show)
pub enum Fault { Large { most: i32 } }
@derive(Show)
pub enum Other { Odd }
pub fn checked(n: i32) -> Result<i32, str> requires n > 0 {
    if n > MOST.to_i32() { .Err("too large") } else { .Ok(n) }
}
pub fn limited(n: i32) -> i32 fails { Fault } requires n > 0 {
    if n > 9 { fail .Large { most: 9 } }
    n
}
pub fn several(n: i32) -> str fails { Fault, Other } requires n > 0 {
    if n > 9 { fail .Large { most: 9 } }
    if n % 2 == 1 { fail .Odd }
    "$n"
}

pub fn Budget.part(mut budget: Budget, amount: u64) -> Budget requires amount > 0 && amount < budget.left {
    budget.left -= amount
    Budget { left: amount, open: true }
}
pub fn Budget.parts(mut budget: Budget, count: u32) -> Vec<Budget> requires count > 0 {
    let out = Vec.new<Budget>()
    for _ in 0u32..count { out.push(Budget { left: budget.left / count.to_u64(), open: true }) }
    budget.open = false
    out
}
pub fn Budget.merge(mut budget: Budget, other: Budget, third: Option<Budget> = .None) -> u64
    requires budget.open && other.open
    requires match third { .Some(more) => more.open, .None => true }
{
    budget.left += other.left + match third { .Some(more) => more.left, .None => 0 }
    budget.left
}
pub fn Budget.larger(a: u64, b: u64) -> u64 requires a != b { if a > b { a } else { b } }

pub struct Gauge { priv level: f64, priv open: bool }
pub fn Gauge.new() -> Gauge { Gauge { level: 1.0, open: true } }
/// @js get name=level
pub fn Gauge.read(gauge: Gauge) -> f64 requires gauge.open { gauge.level }
/// @js set name=level
pub fn Gauge.write(mut gauge: Gauge, level: f64) requires level >= 0.0 { gauge.level = level }
/// @js this
pub fn Gauge.add(mut gauge: Gauge, more: f64) requires more > 0.0 { gauge.level += more }
/// @js iterator
pub fn Gauge.next(mut gauge: Gauge) -> Option<f64> requires gauge.open {
    if gauge.level > 3.0 { gauge.open = false; return .None }
    gauge.level += 1.0
    .Some(gauge.level)
}

/// @js external
pub struct Tank { priv level: i32 }
pub fn Tank.new(level: i32) -> Tank requires level > 0 { Tank { level: level } }
pub fn Tank.pour(mut tank: Tank, amount: i32 = 2) -> i32 requires amount <= tank.level {
    tank.level -= amount
    tank.level
}

pub fn Point.slope(point: Point) -> f64 requires point.x != 0.0 { point.y / point.x }
pub fn wrong(n: u32) -> u32 ensures { r => r > n } { n }

/// @js portable
pub struct Meter { priv total: u32 }
pub fn Meter.new() -> Meter { Meter { total: 0 } }
/// @js async
pub fn Meter.add(mut meter: Meter, n: u32) -> u32 requires n > meter.total { meter.total += n; meter.total }
/// @js async
pub fn later(text: str, times: u32 = 2) -> str requires text.len > 0 && times < 5 { text.repeat(times.to_u64()) }
/// @js await
pub fn visit(n: i32, step: i32 -> i32) -> i32 requires n > 0 { step(step(n)) }
/// @js async tasks
pub fn scale(values: [f64], by: f64) -> Vec<f64> needs { std.tasks.Tasks } requires by != 0.0 {
    std.tasks.par_map(values) { value => value * by }
}
`
const entry = join(dir, "contracts.blood")
writeFileSync(entry, source)

const broken = (message) => ({ name: "RangeError", code: "ERR_BLOOD_REQUIRES", message })
let native, web, output, wasm
const load = async () =>
  (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
before(async () => {
  output = build({ entry, outDir: join(dir, "native") })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(
    webEntry,
    source.replace(/\/\/\/ @js await\n[^]*$/, "").replace(/^\/\/\/ @js async\n/gm, ""),
  )
  wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web") })
  web = await load()
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " names the first condition that does not hold", () => {
    const { forms } = api()
    const slow = { tag: "Slow", value: { by: 9 } }
    assert.equal(forms(4, slow), 5)
    for (const [n, mode, condition] of [
      [3, slow, "even(n) && n <= MOST"],
      [10, slow, "even(n) && n <= MOST"],
      [4, { tag: "Fast" }, "mode is .Slow { by } && by > n"],
      [4, { tag: "Slow", value: { by: 4 } }, "mode is .Slow { by } && by > n"],
      [6, slow, "(if n > 4 { n != 6 } else { true })"],
      [2, slow, "match n { 2 => false, _ => true }"],
      [0, slow, 'n != 0 || "{ //" == "}"'],
    ])
      assert.throws(() => forms(n, mode), broken(`Call forms() only when \`${condition}\`.`))
    assert.equal(forms(4, slow), 5)
    assert.throws(() => forms("4", slow), { code: "ERR_INVALID_ARG_TYPE" })
  })

  test(runtime + " a condition reads every kind of argument", () => {
    const { all } = api()
    const any = { kept: true }
    const values = {
      flag: [true, false],
      text: ["ab", "a"],
      big: [-1n, 0n],
      values: [Float64Array.of(1, 2), Float64Array.of(2, 1)],
      names: [["a", "b"], ["a"]],
      at: [1, null],
      point: [{ x: 2 }, { x: 1 }],
      points: [[{ x: 0 }], []],
      table: [{ a: 1 }, {}],
      pair: [
        [1, "a"],
        [1, ""],
      ],
      boxed: [{ x: 3 }, { x: 2 }],
      port: [3000, 1024],
      tree: [
        { name: "a", children: [{ name: "b", children: [] }] },
        { name: "a", children: [] },
      ],
      key: ["a", 1],
      when: [new Date(1), new Date(0)],
      any: [any],
      units: ["a", ""],
      json: [null, 1],
      last: [undefined, 10],
    }
    const good = Object.values(values).map(([value]) => value)
    assert.equal(all(...good), any)
    const names = Object.keys(values)
    for (const [i, [, wrong]] of Object.values(values).entries()) {
      if (names[i] === "any") continue
      assert.throws(
        () => all(...good.with(i, wrong)),
        (error) => {
          assert.equal(error.code, "ERR_BLOOD_REQUIRES", String(error))
          return error.message.startsWith(
            "Call all() only when `" + names[i].replace(/^values$/, "sorted(values)"),
          )
        },
        names[i],
      )
    }
    assert.equal(all(...good.slice(0, -1)), any)
  })

  test(runtime + " a broken condition leaves the arguments alone", () => {
    const { apply, extend, fillAll, newest, tail, zeros } = api()
    const data = new Uint8Array(3)
    fillAll(data)
    assert.deepEqual([...data], [7, 7, 7])
    const message = "Call fillAll() only when `data.len > 1 && value > 0`."
    assert.throws(() => fillAll(data, 0), broken(message))
    assert.throws(() => fillAll(data.subarray(0, 1), 1), broken(message))
    assert.deepEqual([...data], [7, 7, 7])
    assert.deepEqual([...extend()], [1, 2, 3])
    assert.deepEqual([...extend(Uint8Array.of(5), 6)], [5, 6])
    assert.throws(
      () => extend(new Uint8Array(4)),
      broken("Call extend() only when `data.len() < 4`."),
    )
    assert.deepEqual([...tail(data, 1n)], [7, 7])
    assert.deepEqual([...tail(data, 3n)], [])
    assert.throws(() => tail(data, 4n), broken("Call tail() only when `start <= data.len`."))
    assert.deepEqual([...zeros(2n)], [0, 0])
    assert.throws(() => zeros(9n), broken("Call zeros() only when `n < 9`."))
    assert.equal(newest(["a", "b"]), "b")
    assert.throws(() => newest([]), broken("Call newest() only when `names.len() > 0`."))
    let calls = 0
    const step = (n) => n + ++calls
    assert.equal(apply(undefined, step), 4)
    assert.throws(() => apply(0, step), broken("Call apply() only when `n > 0`."))
    assert.equal(calls, 1)
  })

  test(runtime + " a condition stands beside generics, groups and failures", () => {
    const { Point, checked, firstNumber, firstText, limited, several } = api()
    assert.equal(firstNumber(Int32Array.of(4, 5)), 4)
    assert.equal(firstText(["a"]), "a")
    assert.throws(
      () => firstNumber(new Int32Array()),
      broken("Call firstNumber() only when `items.len() > 0`."),
    )
    assert.throws(() => firstText([]), broken("Call firstText() only when `items.len() > 0`."))
    assert.equal(Point.slope({ x: 2 }), 0.5)
    assert.throws(
      () => Point.slope({ x: 0 }),
      broken("Call Point.slope() only when `point.x != 0.0`."),
    )
    assert.equal(checked(2), 2)
    assert.throws(() => checked(10), { code: "ERR_BLOOD_RESULT", message: "too large" })
    assert.throws(() => checked(0), broken("Call checked() only when `n > 0`."))
    assert.equal(limited(2), 2)
    assert.throws(() => limited(10), { code: "Large", value: { most: 9 } })
    assert.throws(() => limited(0), broken("Call limited() only when `n > 0`."))
    assert.equal(several(2), "2")
    assert.throws(() => several(10), { code: "Large", value: { most: 9 } })
    assert.throws(() => several(3), { code: "ERR_BLOOD_RESULT" })
    assert.throws(() => several(0), broken("Call several() only when `n > 0`."))
  })

  test(runtime + " an instance survives a broken condition", () => {
    const { Budget, Gauge, Tank, split } = api()
    assert.deepEqual([...split(100n, 3)], [34n, 33n, 33n])
    assert.throws(() => split(1n, 0), broken("Call split() only when `parts > 0`."))
    assert.throws(() => new Budget(0n), broken("Call new Budget() only when `amount > 0`."))
    const budget = new Budget(500n)
    assert.equal(budget.spend(200n), 300n)
    const spend = "Call Budget.spend() only when `amount > 0 && amount <= budget.left`."
    assert.throws(() => budget.spend(301n), broken(spend))
    assert.equal(budget.left, 300n)
    const part = budget.part(100n)
    assert.equal(part.left, 100n)
    assert.throws(
      () => budget.part(200n),
      broken("Call Budget.part() only when `amount > 0 && amount < budget.left`."),
    )
    const closed = new Budget(1n)
    closed.close()
    const merge = "Call Budget.merge() only when "
    assert.throws(() => budget.merge(closed), broken(merge + "`budget.open && other.open`."))
    assert.throws(
      () => budget.merge(part, closed),
      broken(merge + "`match third { .Some(more) => more.open, .None => true }`."),
    )
    assert.equal(budget.merge(part), 300n)
    assert.equal(budget.merge(part, new Budget(50n)), 450n)
    assert.throws(() => budget.merge(budget), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => budget.parts(0), broken("Call Budget.parts() only when `count > 0`."))
    assert.deepEqual(
      budget.parts(2).map(({ left }) => left),
      [225n, 225n],
    )
    assert.throws(() => budget.spend(1n), broken("Call Budget.spend() only when `budget.open`."))
    assert.equal(budget.left, 450n)
    budget.dispose()
    assert.throws(() => budget.spend(1n), { code: "ERR_BLOOD_DISPOSED" })
    assert.equal(Budget.larger(1n, 2n), 2n)
    assert.throws(() => Budget.larger(1n, 1n), broken("Call Budget.larger() only when `a != b`."))

    const gauge = new Gauge()
    gauge.level = 2
    assert.throws(
      () => void (gauge.level = -1),
      broken("Set Gauge.level only when `level >= 0.0`."),
    )
    assert.equal(gauge.add(0.5), gauge)
    assert.throws(() => gauge.add(0), broken("Call Gauge.add() only when `more > 0.0`."))
    assert.equal(gauge.level, 2.5)
    assert.deepEqual([...gauge], [3.5])
    assert.throws(() => gauge.level, broken("Read Gauge.level only when `gauge.open`."))
    assert.throws(() => gauge.next(), broken("Call Gauge.next() only when `gauge.open`."))

    assert.throws(() => Tank(0), broken("Call Tank() only when `level > 0`."))
    const tank = Tank(3)
    assert.equal(Tank.pour(tank), 1)
    assert.throws(
      () => Tank.pour(tank),
      broken("Call Tank.pour() only when `amount <= tank.level`."),
    )
    assert.equal(Tank.pour(tank, 1), 0)
  })
}

test("a worker rejects with the condition", async () => {
  const { Meter, later, scale, visit } = native
  assert.equal(await later("ab"), "abab")
  assert.equal(await later("ab", 1, new AbortController().signal), "ab")
  const message = "Call later() only when `text.len > 0 && times < 5`."
  await assert.rejects(later(""), broken(message))
  await assert.rejects(later("a", 5), broken(message))
  await assert.rejects(later("", 1, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  const meter = new Meter()
  assert.equal(await meter.add(2), 2)
  await assert.rejects(meter.add(2), broken("Call Meter.add() only when `n > meter.total`."))
  assert.equal(await meter.add(3), 5)
  let calls = 0
  const step = async (n) => n + ++calls
  await assert.rejects(visit(0, step), broken("Call visit() only when `n > 0`."))
  assert.equal(calls, 0)
  assert.equal(await visit(1, step), 4)
  const values = Float64Array.of(1, 2)
  assert.deepEqual([...(await scale(values, 2))], [2, 4])
  await assert.rejects(scale(values, 0), broken("Call scale() only when `by != 0.0`."))
})

test("a broken promise of the function itself is still a trap", async () => {
  assert.throws(() => native.wrong(1), { code: "ERR_BLOOD_TRAP", message: /ensures_violation/ })
  assert.equal(native.split(4n, 2).length, 2)
  const api = await load()
  assert.throws(() => api.wrong(1), { code: "ERR_BLOOD_TRAP" })
  assert.throws(() => api.split(4n, 2), { code: "ERR_BLOOD_CLOSED" })
  assert.equal(web.split(4n, 2).length, 2)
})

test("a package keeps the helpers of a condition private", () => {
  const root = join(dir, "package")
  mkdirSync(join(root, "src"), { recursive: true })
  writeFileSync(join(root, "package.blood"), 'Package { name: "app", src: "src", caps: [] }\n')
  writeFileSync(
    join(root, "src/limits.blood"),
    "namespace app.limits\n\npub const MOST: u32 = 3\npub struct Range { pub from: u32, pub to: u32 }\n",
  )
  const api = join(root, "src/api.blood")
  const source = `namespace app

priv fn inside(range: app.limits.Range, n: u32) -> bool { n >= range.from && n < range.to }
pub fn pick(range: app.limits.Range, n: u32 = app.limits.MOST) -> u32 requires inside(range, n) { n }`
  writeFileSync(api, source)
  const { pick } = require(build({ entry: api, outDir: join(root, "dist") }).binary)
  assert.equal(pick({ from: 1, to: 4 }), 3)
  assert.throws(() => pick({ from: 1, to: 3 }), broken("Call pick() only when `inside(range, n)`."))
  assert.equal(readFileSync(api, "utf8"), source)
})

test("declarations and source imports show the conditions", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  assert.ok(
    types.includes(`/**
 * Split an amount into parts that differ by one cent at most.
 * Requires \`parts > 0\`.
 */
export declare function split(amount: bigint, parts: number): globalThis.BigUint64Array`),
  )
  assert.ok(
    types.includes(`  /**
   * Spend a part and return the rest.
   * Requires \`budget.open\`.
   * Requires \`amount > 0 && amount <= budget.left\`.
   */
  spend(amount: bigint): bigint`),
  )
  assert.doesNotMatch(types, /ensures|rest ==/)
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { split } from ${JSON.stringify(new URL("../examples/budget.blood", import.meta.url).href)}
assert.throws(() => split(1n, 0), { code: "ERR_BLOOD_REQUIRES" })
assert.equal(split(1n, 1).length, 1)
`,
  ])
})

test("a clause ends where its function starts", () => {
  const parse = (clauses, rest = "") =>
    parseModule(
      `namespace forms\npub fn f(a: u32, b: u32) -> u32 ${clauses}{ a }\n${rest}`,
      "forms.blood",
    ).functions
  const branches = "match a { 0 => false, _ => true }"
  for (const [clauses, ...conditions] of [
    ["requires a > 0 ", "a > 0"],
    ["requires a > 0", "a > 0"],
    ["requires a > 0 requires b > 0 ", "a > 0", "b > 0"],
    ["requires a > 0\n    && b > 0\n", "a > 0 && b > 0"],
    ["requires a > 0 // not { here\n  && b > 0 // nor here\n", "a > 0 && b > 0"],
    ["requires (\n  a > 0 ||\n  b > 0\n) ", "(a > 0 || b > 0)"],
    [`requires ${branches} `, branches],
    [`requires ${branches} && b > 0 `, branches + " && b > 0"],
    [`requires ${branches} == true requires b > 0 `, branches + " == true", "b > 0"],
    ["requires match a { _ => a } is 1 ", "match a { _ => a } is 1"],
    ["requires if a > 1 { true } else { b > 1 } ", "if a > 1 { true } else { b > 1 }"],
    ["requires Pair { a: a } == Pair { a: b } ", "Pair { a: a } == Pair { a: b }"],
    ['requires text("{ \\"}") != "}" ', 'text("{ \\"}") != "}"'],
    ["ensures { r => r > 0 } "],
    ["ensures |r| r > 0 "],
    [`ensures |r| ${branches} requires b > 0 `, "b > 0"],
    ["requires a > 0 ensures { r => r > 0 } requires b > 0 ", "a > 0", "b > 0"],
  ])
    for (const rest of [
      "",
      "@inline\npub fn g() { }",
      "/// g\npub fn g() { }",
      "priv const N: u32 = 1",
    ]) {
      const [f, g] = parse(clauses, rest)
      assert.deepEqual(f.requires, conditions.length ? conditions : undefined, clauses)
      assert.equal(!!g, rest.includes("g()"))
    }
  for (const clauses of ["requires", "requires a > 0 where b "])
    assert.throws(
      () => parseModule(`namespace forms\npub fn f(a: u32) -> u32 ${clauses}`, "forms.blood"),
      /forms\.blood:2:\d+: Expected a body for 'f'\./,
    )
  // Blood checks the condition itself and names its place in the source.
  const entry = join(dir, "wrong.blood")
  writeFileSync(entry, "namespace wrong\n\npub fn f(a: u32) -> u32\n    requires a > true\n{ a }\n")
  assert.throws(() => build({ entry, outDir: join(dir, "wrong") }), {
    code: "ERR_BLOOD_BUILD",
    message: /expected `u32`, found `bool`.* at entry\.blood:4:/,
  })
})
