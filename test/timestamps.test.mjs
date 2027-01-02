import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { runInNewContext } from "node:vm"
import { build, buildWasm } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-timestamps-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const a = new Date("2027-01-01T09:30:00.123Z")
const b = new Date(-1)
// A Blood type with a timestamp inside, and values that arrive unchanged.
const contents = {
  Plain: ["std.time.Timestamp", [a, b]],
  Optional: ["Option<std.time.Timestamp>", [a, null]],
  Box: ["Box<std.time.Timestamp>", [a]],
  Due: ["Due", [b]],
  Record: [
    "Event",
    [
      { at: a, until: b },
      { at: a, until: null },
    ],
  ],
  Variant: ["Change", [{ tag: "Never" }, { tag: "On", value: a }]],
  Union: ["Mixed", [a, "text"]],
  Chain: ["Node", [{ at: a, next: { at: b, next: null } }]],
  Tuple: ["(std.time.Timestamp, u32)", [[a, 1]]],
  Vector: ["Vec<std.time.Timestamp>", [[], [a, b]]],
  Options: ["Vec<Option<std.time.Timestamp>>", [[null, a]]],
  Rows: ["Vec<Vec<std.time.Timestamp>>", [[[a], [], [b, a]]]],
  Array: ["[std.time.Timestamp; 2]", [[a, b]]],
  Lookup: ["Map<str, std.time.Timestamp>", [{ x: a, y: b }]],
  Tree: ["std.BTreeMap<str, Event>", [{ x: { at: a, until: null } }]],
}
const source =
  readFileSync(new URL("../examples/dates.blood", import.meta.url), "utf8") +
  `
pub struct Event { pub at: std.time.Timestamp, pub until: Option<std.time.Timestamp> = .None }
pub enum Change { Never, On(std.time.Timestamp) }
/// @js union
pub enum Mixed { At(std.time.Timestamp), Text(str) }
pub struct Node { pub at: std.time.Timestamp, pub next: Option<Box<Node>> = .None }
/// @js transparent
pub struct Due { pub at: std.time.Timestamp }
/// @js error
@derive(Show)
pub enum Late { Since(std.time.Timestamp) }

${Object.entries(contents)
  .map(
    ([name, [type]]) => `pub fn echo${name}(move value: ${type}) -> ${type} { value }
pub fn call${name}(value: ${type}, change: (${type}) -> ${type}) -> ${type} { change(value) }`,
  )
  .join("\n")}

pub fn nanos(at: std.time.Timestamp) -> i64 { at.ns }
pub fn time(ns: i64) -> std.time.Timestamp { std.time.Timestamp { ns: ns } }
pub fn listed(ns: i64) -> Vec<std.time.Timestamp> { [std.time.Timestamp { ns: ns }] }
pub fn epoch(at: std.time.Timestamp = std.time.Timestamp { ns: 0 }) -> std.time.Timestamp { at }
pub fn late(at: std.time.Timestamp) fails { Late } { fail .Since(at) }
pub fn modern(at: std.time.Timestamp) -> bool requires at.ns > 0 { true }
/// @js types=std.time.Timestamp name=firstTime
/// @js types=JSDate name=firstDate
pub fn first<T: Clone>(items: Vec<T>) -> Option<T> {
    if items.len() == 0 { .None } else { .Some(items[0].clone()) }
}
pub struct Alarm { priv at: std.time.Timestamp }
pub fn Alarm.new(at: std.time.Timestamp) -> Alarm { Alarm { at: at } }
/// @js get name=at
pub fn Alarm.read(alarm: Alarm) -> std.time.Timestamp { alarm.at }
/// @js set name=at
pub fn Alarm.write(mut alarm: Alarm, at: std.time.Timestamp) { alarm.at = at }

/// @js async
pub fn later(at: std.time.Timestamp) -> Event { Event { at } }
/// @js await
pub fn ask(change: std.time.Timestamp -> std.time.Timestamp) -> std.time.Timestamp {
    change(std.time.Timestamp { ns: 1999999 })
}
pub fn now() -> std.time.Timestamp needs { std.sys.Clock } { std.sys.Clock.wall() }
`
const entry = join(dir, "times.blood")
let native, web
before(async () => {
  writeFileSync(entry, source)
  native = require(build({ entry, outDir: join(dir, "native") }).binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source.replace(/\/\/\/ @js async\n[^]*$/, ""))
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web") })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  web = await instantiate(readFileSync(wasm.binary))
})

// The milliseconds whose nanoseconds fit in 64 bits.
const limit = 9223372036854
const range = { code: "ERR_OUT_OF_RANGE", name: "RangeError" }

test("a timestamp is a Date in every kind of value", () => {
  for (const api of [native, web]) {
    for (const [name, [, values]] of Object.entries(contents))
      for (const value of values) {
        assert.deepEqual(api["echo" + name](value), value, name)
        const seen = []
        const change = (item) => {
          seen.push(item)
          return value
        }
        assert.deepEqual(api["call" + name](value, change), value, name)
        assert.deepEqual(seen, [value], name)
      }
    assert.deepEqual(api.firstTime([a, b]), a)
    assert.deepEqual(api.firstDate([b, a]), b)
    assert.equal(api.firstTime([]), null)
    assert.deepEqual(api.epoch(), new Date(0))
    assert.deepEqual(api.epoch(a), a)
    assert.throws(
      () => api.late(a),
      (error) => error.code === "Since" && error.value.getTime() === a.getTime(),
    )
    assert.equal(api.modern(a), true)
    assert.throws(() => api.modern(b), { code: "ERR_BLOOD_REQUIRES" })
    const alarm = new api.Alarm(a)
    assert.deepEqual(alarm.at, a)
    alarm.at = b
    assert.deepEqual(alarm.at, b)
    assert.throws(() => (alarm.at = 5), { code: "ERR_INVALID_ARG_TYPE" })

    const start = new Date("2027-01-01T09:30:00Z")
    const end = new Date("2027-01-15T09:30:00Z")
    assert.deepEqual(api.startTrial(start, 14), { start, end })
    // Blood's timestamps end in 2262.
    assert.throws(() => api.startTrial(new Date("2200-01-01"), 65535), { code: "ERR_BLOOD_RESULT" })
  }
})

test("milliseconds become nanoseconds, and nanoseconds round down", () => {
  for (const api of [native, web]) {
    for (const ms of [-limit, -1, 0, 1, a.getTime(), limit]) {
      assert.equal(api.nanos(new Date(ms)), BigInt(ms) * 1000000n)
      assert.deepEqual(api.echoPlain(new Date(ms)), new Date(ms))
      assert.deepEqual(api.echoVector([new Date(ms)]), [new Date(ms)])
    }
    for (const [ns, ms] of [
      [1n, 0],
      [999999n, 0],
      [1000000n, 1],
      [-1n, -1],
      [-1000000n, -1],
      [-1000001n, -2],
      [2n ** 63n - 1n, limit],
      [-(2n ** 63n), -limit - 1],
    ]) {
      assert.equal(api.time(ns).getTime(), ms)
      assert.equal(api.listed(ns)[0].getTime(), ms)
    }
    // JavaScript keeps its own object, and a changed method cannot fake the time.
    const own = new Date(20)
    own.getTime = () => 5
    assert.equal(api.nanos(own), 20000000n)
    assert.notEqual(api.echoPlain(a), a)
    assert.equal(api.nanos(runInNewContext("new Date(-42)")), -42000000n)
  }
})

test("a Date that Blood cannot count fails before the call", () => {
  for (const api of [native, web]) {
    for (const ms of [limit + 1, -limit - 1, 8.64e15, -8.64e15]) {
      const date = new Date(ms)
      for (const run of [
        () => api.nanos(date),
        () => api.echoVector([a, date]),
        () => api.echoRecord({ at: a, until: date }),
        () => api.echoVariant({ tag: "On", value: date }),
        () => api.epoch(date),
      ])
        assert.throws(run, { ...range, message: /^Pass a Date from 1677 to 2262 for argument `/ })
      // A JSDate counts milliseconds, so it has the whole range.
      assert.deepEqual(api.firstDate([date]), date)
    }
    assert.throws(() => api.nanos(new Date(NaN)), range)
    for (const value of [null, undefined, 0, 5n, "", {}, Object.create(Date.prototype)]) {
      assert.throws(() => api.nanos(value), { code: "ERR_INVALID_ARG_TYPE" })
      assert.throws(() => api.echoVector([value]), { code: "ERR_INVALID_ARG_TYPE" })
    }
    assert.deepEqual(api.echoPlain(a), a)
  }
  assert.throws(() => native.callPlain(a, () => new Date(8.64e15)), range)
})

test("a worker and the clock use the same Date", async () => {
  const value = new Date(a)
  const pending = native.later(value)
  value.setTime(0)
  assert.deepEqual(await pending, { at: a, until: null })
  await assert.rejects(native.later(new Date(8.64e15)), range)
  const seen = []
  assert.deepEqual(await native.ask(async (date) => (seen.push(date), a)), a)
  assert.deepEqual(seen, [new Date(1)])
  await assert.rejects(
    native.ask(async () => new Date(-8.64e15)),
    range,
  )
  const before = Date.now()
  const now = native.now().getTime()
  assert.ok(now >= before - 1 && now <= Date.now() + 1, `${now} is not between the two calls.`)
})

test("TypeScript sees a Date", () => {
  writeFileSync(
    join(dir, "check.mts"),
    `
import { echoPlain, echoOptional, later, startTrial } from "./native/index.js"
import type { Event } from "./native/index.js"
const a: Date = echoPlain(new Date())
const b: Date | null = echoOptional(null)
const event: Event = { at: a }
const c: Promise<{ at: Date; until: Date | null }> = later(a)
const end: Date = startTrial(a, 1).end
// @ts-expect-error A timestamp alone is not a Date.
echoPlain(20n)
// @ts-expect-error Nor is the record in Blood.
echoPlain({ ns: 20n })
`,
  )
  const options = "--strict --noEmit --module nodenext --target es2022 check.mts"
  execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), ...options.split(" ")], {
    cwd: dir,
  })
})
