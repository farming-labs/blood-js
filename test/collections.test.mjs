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
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-collections-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const entry = join(dir, "collections.blood")
const nested = (name, depth, leaf = "i32") =>
  `${name}<str, `.repeat(depth) + leaf + ">".repeat(depth)
// A tree counts as two levels, so this type sits exactly at the limit.
const mixed = nested("Map", 29, "std.BTreeMap<str, i32>")
writeFileSync(
  entry,
  readFileSync(new URL("../examples/collections.blood", import.meta.url), "utf8") +
    `
@derive(std.Eq, std.Hash, std.Ord)
pub enum Role { Reader, Writer }
pub struct Point { pub x: i32, pub label: str }
/// @js opaque
pub struct JSValue { pub slot: u64 }
/// @js reference
pub struct JSReference { pub slot: u64 }
/// @js date
pub struct JSDate { pub milliseconds: i64 }
/// @js union
pub enum Filter { Name(str), Fields(Map<str, i64>) }
pub struct Account {
  pub roles: Set<Role>
  pub limits: std.BTreeMap<str, Option<i64>>
  pub places: Map<str, Map<str, Point>>
  pub backup: Option<Map<str, bool>>
}
pub fn account(a: Account) -> Account { a.clone() }
pub fn accounts(items: Vec<Map<str, Account>>) -> Vec<Map<str, Account>> { items.clone() }
pub fn rows(m: Map<str, Vec<i32>>) -> Map<str, Vec<i32>> { m.clone() }
pub fn lists(m: std.Map<str, Vec<str>>) -> std.Map<str, Vec<str>> { m.clone() }
pub fn values(m: Map<str, JSValue>) -> Map<str, JSValue> { m.clone() }
pub fn marks(m: Map<str, JSReference>) -> Map<str, JSReference> { m.clone() }
pub fn documents(m: Map<str, std.json.Value>) -> Map<str, std.json.Value> { m.clone() }
pub fn dates(m: Map<str, JSDate>) -> Map<str, JSDate> { m.clone() }
pub fn sorted(m: Map<str, u8>) -> std.BTreeMap<str, u8> {
  let out = std.BTreeMap.new<str, u8>()
  m.for_each({ key, value => out.insert(key.clone(), value) })
  out
}
pub fn maybe(m: Option<Map<str, bool>>) -> Option<Map<str, bool>> { m.clone() }
pub fn maybe_set(s: Option<Set<str>>) -> Option<Set<str>> { s.clone() }
pub fn filter(f: Filter) -> Filter { f.clone() }
pub fn ids(s: Set<i64>) -> Set<i64> { s.clone() }
pub fn flags(s: std.Set<bool>) -> std.Set<bool> { s.clone() }
pub fn weights(s: Set<f32>) -> Set<f32> { s.clone() }
pub fn ports(s: std.BTreeSet<u16>) -> std.BTreeSet<u16> { s.clone() }
pub fn roles(s: std.BTreeSet<Role>) -> std.BTreeSet<Role> { s.clone() }
pub fn groups(v: Vec<Set<str>>) -> Vec<Set<str>> { v.clone() }
pub fn deep(m: ${nested("Map", 31)}) -> ${nested("Map", 31)} { m.clone() }
pub fn mixed(m: ${mixed}) -> ${mixed} { m.clone() }
/// @js types=Map<str,u32> name=counts
pub fn echo<T: Clone>(value: T) -> T { value.clone() }
pub fn checked(m: Map<str, i32>) -> Result<Map<str, i32>, str> {
  if m.len() == 0u64 { return .Err("Pass at least one entry.") }
  .Ok(m.clone())
}
pub struct Registry { entries: Map<str, i32> }
pub fn Registry.new(entries: Map<str, i32>) -> Registry { Registry { entries: entries.clone() } }
/// @js get
pub fn Registry.entries(r: Registry) -> Map<str, i32> { r.entries.clone() }
pub fn Registry.names(r: Registry) -> std.BTreeSet<str> {
  let out = std.BTreeSet.new<str>()
  for name in r.entries.keys_view() { out.insert(name.clone()) }
  out
}
`,
)

let native, web, out
const workers = ["rows", "ids"]
before(async () => {
  out = build({ entry, outDir: join(dir, "native"), release: true, async: workers })
  native = require(out.binary)
  const wasm = buildWasm({ entry, outDir: join(dir, "web") })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
})

const invalid = { code: "ERR_INVALID_ARG_TYPE" }
for (const runtime of ["native", "web"]) {
  test(runtime + " converts string maps to plain objects and sets to Set objects", async () => {
    const api = runtime === "native" ? native : web
    const counts = api.tally(["b", "a", "b"])
    assert.deepEqual(counts, { b: 2, a: 1 })
    assert.deepEqual(Object.keys(counts), ["b", "a"])
    assert.equal(Object.getPrototypeOf(counts), Object.prototype)
    assert.deepEqual(api.tally([]), {})
    assert.equal(api.best({}), null)
    assert.equal(api.best({ low: -1, high: 2.5 }), "high")
    const tags = api.merge(new Set(["z", "b"]), new Set(["b", "a"]))
    assert.ok(tags instanceof Set)
    assert.deepEqual([...tags], ["a", "b", "z"])
    assert.deepEqual(api.merge(new Set(), new Set()), new Set())
    assert.deepEqual(Object.keys(api.sorted({ b: 1, c: 2, a: 3 })), ["a", "b", "c"])
    assert.deepEqual(api.counts({ a: 2 ** 32 - 1 }), { a: 2 ** 32 - 1 })
  })

  test(runtime + " keeps special keys as own data properties", () => {
    const api = runtime === "native" ? native : web
    const input = JSON.parse('{"__proto__":1,"constructor":2,"toString":3,"":4}')
    Object.assign(input, { "\0c": 5, 海: 6, 7: 8, ["k".repeat(1000)]: 9, "a.b": 10 })
    const output = api.sorted(input)
    assert.equal(Object.getPrototypeOf(output), Object.prototype)
    assert.deepEqual(new Map(Object.entries(output)), new Map(Object.entries(input)))
    for (const [key, field] of Object.entries(Object.getOwnPropertyDescriptors(output)))
      assert.deepEqual(
        field,
        { value: input[key], writable: true, enumerable: true, configurable: true },
        key,
      )
    assert.deepEqual(api.sorted(Object.assign(Object.create(null), { a: 1 })), { a: 1 })
    assert.deepEqual(api.sorted(new Proxy({ a: 1 }, {})), { a: 1 })
  })

  test(runtime + " composes maps and sets with every other value", async () => {
    const api = runtime === "native" ? native : web
    const account = {
      roles: new Set(["Writer", "Reader"]),
      limits: { daily: 2n ** 62n, none: null },
      places: { home: { door: { x: -1, label: "海" } }, away: {} },
      backup: null,
    }
    assert.deepEqual(api.account(account), account)
    const full = { ...account, backup: { on: true } }
    assert.deepEqual(api.accounts([{ a: account, b: full }, {}]), [{ a: account, b: full }, {}])
    const rows = { a: Int32Array.of(1, -2, 3).subarray(1), b: new Int32Array() }
    assert.deepEqual(await api.rows(rows), rows)
    assert.deepEqual(api.lists({ a: ["x", ""], b: [] }), { a: ["x", ""], b: [] })
    const symbol = Symbol()
    const values = api.values({ symbol, missing: undefined, nothing: null })
    assert.equal(values.symbol, symbol)
    assert.ok(Object.hasOwn(values, "missing"))
    assert.deepEqual(api.documents({ a: { b: [1, null] } }), { a: { b: [1, null] } })
    const mark = api.createReference({})
    assert.equal(api.marks({ mark }).mark, mark)
    api.disposeReference(mark)
    assert.throws(() => api.marks({ mark }), { code: "ERR_BLOOD_REFERENCE" })
    const when = new Date(-1)
    const dates = api.dates({ when })
    assert.deepEqual(dates, { when })
    assert.notEqual(dates.when, when)
    assert.equal(api.maybe(null), null)
    assert.deepEqual(api.maybe({}), {})
    assert.equal(api.maybe_set(null), null)
    assert.deepEqual(api.maybe_set(new Set(["a"])), new Set(["a"]))
    assert.equal(api.filter("name"), "name")
    assert.deepEqual(api.filter({ id: 1n }), { id: 1n })
    assert.deepEqual([...(await api.ids(new Set([3n, -1n])))], [3n, -1n])
    assert.deepEqual([...api.flags(new Set([true, false]))], [true, false])
    assert.deepEqual([...api.weights(new Set([0.5, 2]))], [0.5, 2])
    assert.deepEqual([...api.ports(new Set([443, 80]))], [80, 443])
    assert.deepEqual([...api.roles(new Set(["Writer", "Reader"]))], ["Reader", "Writer"])
    assert.deepEqual(api.groups([new Set(["a"]), new Set()]), [new Set(["a"]), new Set()])
    for (const [name, depth] of [
      ["deep", 31],
      ["mixed", 30],
    ]) {
      const value = JSON.parse('{"k":'.repeat(depth) + "1" + "}".repeat(depth))
      assert.deepEqual(api[name](value), value)
    }
    assert.deepEqual(api.checked({ a: 1 }), { a: 1 })
    assert.throws(() => api.checked({}), { code: "ERR_BLOOD_RESULT" })
    const registry = new api.Registry({ b: 1, a: 2 })
    assert.deepEqual(registry.entries, { b: 1, a: 2 })
    assert.deepEqual([...registry.names()], ["a", "b"])
    registry.dispose()
  })

  test(runtime + " snapshots own enumerable string keys once", () => {
    const api = runtime === "native" ? native : web
    let reads = 0
    const input = {
      get a() {
        reads++
        return 1
      },
      [Symbol("hidden")]: 2,
    }
    Object.defineProperty(input, "hidden", { value: 3 })
    assert.deepEqual(api.sorted(input), { a: 1 })
    assert.equal(reads, 1)
    const removes = {
      get a() {
        delete this.toString
        return 1
      },
      toString: 2,
    }
    assert.throws(() => api.sorted(removes), { ...invalid, message: /m\.toString/ })
    assert.throws(
      () =>
        api.sorted({
          get a() {
            throw new RangeError("getter")
          },
        }),
      /getter/,
    )
    const many = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => ["k" + i, i % 256]))
    assert.deepEqual(api.sorted(many), many)
    const items = new Set(Array.from({ length: 20_000 }, (_, i) => i))
    assert.deepEqual(api.ports(items), items)
  })

  test(runtime + " refuses containers it would otherwise read as empty", async () => {
    const api = runtime === "native" ? native : web
    class Scores {
      high = 1
    }
    const maps = [
      new Map([["a", 1]]),
      new Set(),
      new Date(),
      new Scores(),
      Object.create({ inherited: 1 }),
      new Proxy(new Map([["a", 1]]), {}),
      new Proxy(new Scores(), {}),
      [1],
      Float64Array.of(1),
      null,
      undefined,
      "a",
      1,
      () => {},
    ]
    for (const value of maps)
      assert.throws(() => api.best(value), {
        ...invalid,
        message: "Pass a plain object for argument `scores`.",
      })
    const fake = Object.create(Set.prototype)
    for (const value of [["a"], {}, new Map(), new WeakSet(), fake, null, undefined, "a"])
      assert.throws(() => api.merge(value, new Set()), {
        ...invalid,
        message: "Pass a Set for argument `left`.",
      })
    assert.throws(() => api.best({ a: "1" }), { ...invalid, message: /`scores\.a`/ })
    assert.throws(() => api.best({ a: NaN }), { code: "ERR_OUT_OF_RANGE" })
    assert.throws(() => api.merge(new Set(["a", 1]), new Set()), invalid)
    assert.throws(() => api.roles(new Set(["Admin"])), { code: "ERR_OUT_OF_RANGE" })
    await assert.rejects(async () => api.rows({ a: [1] }), invalid)
    const account = { roles: new Set(), limits: {}, places: {}, backup: null }
    assert.throws(() => api.account({ ...account, roles: [] }), { ...invalid, message: /a\.roles/ })
    assert.deepEqual(api.maybe({ ok: true }), { ok: true })
  })

  test(runtime + " accepts plain objects and sets from another realm", () => {
    const api = runtime === "native" ? native : web
    assert.equal(api.best(runInNewContext("({ a: 1 })")), "a")
    const set = runInNewContext("new Set(['b', 'a'])")
    assert.deepEqual([...api.merge(set, new Set())], ["a", "b"])
    assert.throws(() => api.best(runInNewContext("new Map()")), invalid)
  })
}

test("a worker keeps the entries and set items from the moment of the call", async () => {
  const rows = { a: Int32Array.of(1, 2) }
  const first = native.rows(rows)
  rows.a.fill(0)
  rows.b = new Int32Array(1)
  assert.deepEqual(await first, { a: Int32Array.of(1, 2) })
  const ids = new Set([1n])
  const second = native.ids(ids)
  ids.clear()
  assert.deepEqual(await second, new Set([1n]))
})

test("loaders and declarations describe index signatures and sets", async () => {
  assert.deepEqual(require(out.cjs).tally(["a"]), { a: 1 })
  assert.equal((await import(pathToFileURL(out.esm))).best({ a: 1 }), "a")
  assert.equal(readFileSync(out.types, "utf8"), generateTypes({ entry, async: workers }))
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { tally, best, merge, account, rows, ids, maybe, documents, filter, Registry, type Account, type Role } from "./native/index.js"
import { instantiate } from "./web/index.js"
const counts: { [key: string]: number } = tally(["a"])
const record: Record<string, number> = counts
const name: string | null = best(record)
const tags: Set<string> = merge(new Set(["a"]), new Set())
const roles: Set<Role> = new Set(["Reader"])
const value: Account = { roles, limits: { a: 1n, b: null }, places: { a: { b: { x: 1, label: "" } } }, backup: null }
const limit: bigint | null | undefined = account(value).limits["a"]
const out: Promise<{ [key: string]: Int32Array }> = rows({ a: new Int32Array(1) })
const big: Promise<Set<bigint>> = ids(new Set([1n]))
const optional: { [key: string]: boolean } | null = maybe(null)
documents({ a: { b: [1, null] } })
const either: string | { [key: string]: bigint } = filter({ id: 1n })
const entries: { [key: string]: number } = new Registry({ a: 1 }).entries
const web = await instantiate(new Uint8Array())
const sorted: Set<string> = web.merge(tags, tags)
// @ts-expect-error A JavaScript Map is a different container.
best(new Map([["a", 1]]))
// @ts-expect-error Every value has the declared type.
best({ a: "1" })
// @ts-expect-error Pass a Set instead of an array.
merge(["a"], new Set())
// @ts-expect-error Only declared variants belong in the set.
web.roles(new Set(["Admin"]))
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
      "consumer.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})

test("unsupported keys, items and nesting fail at the declaration", () => {
  const parse = (type) =>
    parseModule(
      `namespace bad\npub struct Point { pub x: i32 }\npub fn example(value: ${type}) {}`,
      "bad.blood",
    )
  for (const type of ["Map<i32, str>", "Map<Point, str>", "std.BTreeMap<u64, str>"])
    assert.throws(() => parse(type), /bad\.blood:3:\d+: Use `str` keys/)
  for (const type of ["Set<Vec<u8>>", "Set<Point>", "Set<Option<i32>>", "std.BTreeSet<Set<str>>"])
    assert.throws(() => parse(type), /scalar, string or fieldless enum in a set/)
  for (const type of [
    "Map<str>",
    "Map<str, ()>",
    "Map<str, [i32]>",
    "Set<str",
    "Option<Option<Map<str, i32>>>",
  ])
    assert.throws(() => parse(type), SyntaxError)
  assert.throws(() => parse(nested("Map", 32)), /at most 31/)
  assert.throws(() => parse(nested("Map", 30, "std.BTreeMap<str, i32>")), /at most 31/)
  assert.throws(() => parse("Vec<".repeat(31) + "Map<str, i32>" + ">".repeat(31)), /at most 31/)
  const own = parseModule(
    "namespace own\npub struct Map { pub x: i32 }\npub fn area(value: Map) -> i32 { value.x }",
  )
  assert.equal(own.functions[0].params[0].type.kind, "record")
})
