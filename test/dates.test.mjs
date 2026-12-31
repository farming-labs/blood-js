import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { runInNewContext } from "node:vm"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-dates-"))
const require = createRequire(import.meta.url)
const source = readFileSync(new URL("../examples/dates.blood", import.meta.url), "utf8")
const entry = join(dir, "calendar.blood")
let native, web, output
before(async () => {
  writeFileSync(
    entry,
    source +
      `
pub struct Event {
    pub start: JSDate
    pub end: Option<JSDate>
}

pub fn events(items: Vec<Event>) -> Vec<Event> { items.clone() }
pub fn event(value: Event) -> Event { value.clone() }
pub fn date(value: i64) -> JSDate { JSDate { milliseconds:value } }
pub fn optional(value: Option<JSDate>) -> Option<JSDate> { value.clone() }
pub fn range(items: Vec<Option<JSDate>>) -> Vec<Option<JSDate>> { items.clone() }
pub fn later(value: JSDate) -> JSDate { value }
pub fn adjust(value:JSDate, change:JSDate -> JSDate) -> JSDate { change(value) }
pub fn scheduled(value:JSDate, change:JSDate -> JSDate) -> JSDate { change(value) }
`,
  )
  output = build({
    entry,
    outDir: join(dir, "native"),
    async: ["later", "scheduled"],
    release: true,
  })
  native = require(output.binary)
  const w = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
})
after(() => rmSync(dir, { recursive: true, force: true }))

const limit = 8640000000000000
for (const target of ["native", "web"]) {
  test(target + " passes dates in and out of callbacks", async () => {
    const api = target === "native" ? native : web
    const first = new Date(-1)
    const change = (date) => {
      assert.notEqual(date, first)
      assert.ok(date instanceof Date)
      return new Date(date.getTime() + 43)
    }
    assert.deepEqual(api.adjust(first, change), new Date(42))
    assert.deepEqual(await api.scheduled(first, change), new Date(42))
    if (target === "native") {
      await assert.rejects(
        api.scheduled(first, () => ({})),
        { code: "ERR_INVALID_ARG_TYPE" },
      )
      assert.throws(() => api.adjust(first, () => new Date(NaN)), { code: "ERR_OUT_OF_RANGE" })
    }
  })
  test(
    target + " preserves Date milliseconds, optional fields, lists and cross-realm dates",
    () => {
      const api = target === "native" ? native : web
      for (const ms of [-limit, -1, 0, 1, limit]) {
        const input = new Date(ms)
        assert.equal(api.timestamp(input), BigInt(ms))
        const out = api.addMinutes(input, 0)
        assert.ok(out instanceof Date)
        assert.notEqual(out, input)
        assert.equal(out.getTime(), ms)
        assert.deepEqual(api.date(BigInt(ms)), input)
      }
      assert.equal(api.timestamp(runInNewContext("new Date(-42)")), -42n)
      const wrapped = new Date(20)
      wrapped.getTime = () => {
        throw Error("overridden")
      }
      assert.equal(api.timestamp(wrapped), 20n)
      assert.equal(api.addMinutes(new Date(-59958), 1).getTime(), 42)
      assert.equal(api.optional(null), null)
      assert.deepEqual(api.optional(new Date(-1)), new Date(-1))
      const pair = { start: new Date(-20), end: new Date(22) }
      assert.deepEqual(api.event(pair), pair)
      const values = [pair, { start: new Date(0), end: null }]
      const out = api.events(values)
      assert.deepEqual(out, values)
      out[0].start.setTime(90)
      assert.equal(pair.start.getTime(), -20)
      assert.deepEqual(api.range([null, new Date(-1)]), [null, new Date(-1)])
    },
  )
  test(target + " rejects invalid dates, impostors and impossible outputs and recovers", () => {
    const api = target === "native" ? native : web
    for (const value of [
      null,
      undefined,
      0,
      20n,
      "",
      {},
      Object.create(Date.prototype),
      new Proxy(new Date(), {}),
    ])
      assert.throws(() => api.timestamp(value), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => api.timestamp(new Date(NaN)), { code: "ERR_OUT_OF_RANGE" })
    assert.throws(() => api.events([{ start: new Date(NaN), end: null }]), {
      code: "ERR_OUT_OF_RANGE",
    })
    for (const ms of [BigInt(limit) + 1n, -BigInt(limit) - 1n, 2n ** 63n - 1n])
      assert.throws(() => api.date(ms), { code: "ERR_BLOOD_RESULT" })
    assert.equal(api.timestamp(new Date(42)), 42n)
  })
}
test("a worker receives the timestamp before JavaScript can mutate it", async () => {
  const value = new Date(42)
  const pending = native.later(value)
  value.setTime(0)
  assert.deepEqual(await pending, new Date(42))
  await assert.rejects(native.later(new Date(NaN)), { code: "ERR_OUT_OF_RANGE" })
  assert.deepEqual(await native.later(new Date(0)), new Date(0))
})
test("awaited callbacks accept Date replies without sharing the original object", async () => {
  const asyncEntry = join(dir, "awaited.blood")
  writeFileSync(
    asyncEntry,
    source +
      `
/// @js await
pub fn visit(value:JSDate, change:JSDate -> JSDate) -> JSDate { change(value) }
`,
  )
  const m = require(
    build({ entry: asyncEntry, release: true, outDir: join(dir, "awaited") }).binary,
  )
  const value = new Date(-42)
  const out = await m.visit(value, async (date) => {
    date.setTime(42)
    return date
  })
  assert.equal(out.getTime(), 42)
  assert.equal(value.getTime(), -42)
  await assert.rejects(
    m.visit(value, async () => new Date(NaN)),
    { code: "ERR_OUT_OF_RANGE" },
  )
  assert.equal((await m.visit(value, async (date) => date)).getTime(), -42)
})
test("dates keep their public type in both loaders and require the i64 layout", () => {
  const invalid = join(dir, "invalid.blood")
  writeFileSync(invalid, source.replace("milliseconds: i64", "milliseconds: f64"))
  assert.throws(() => generateTypes({ entry: invalid }), /milliseconds: i64/)
  writeFileSync(
    join(dir, "check.mts"),
    `
import {addMinutes, optional, later, timestamp} from "./native/index.js"
import {instantiate} from "./web/index.js"
const a: Date = addMinutes(new Date(), 2)
const b: Date | null = optional(null)
const c: Promise<Date> = later(a)
const web = await instantiate(new Uint8Array())
const d: Date = web.events([{start:a,end:b}])[0].start
// @ts-expect-error A timestamp alone is not a Date.
timestamp(20n)
// @ts-expect-error A record cannot impersonate the date type.
web.addMinutes({milliseconds: 0n}, 1)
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
      "check.mts",
    ],
    { cwd: dir },
  )
})
