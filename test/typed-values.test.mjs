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

const dir = mkdtempSync(join(tmpdir(), "blood-typed-values-"))
const require = createRequire(import.meta.url)
const source = readFileSync(new URL("../examples/typed-values.blood", import.meta.url), "utf8")
const symbol = Symbol("key")
const foreign = runInNewContext("globalThis")
const huge = (1n << 4096n) + 17n
const cases = [
  ["JSBigInt", "integer", -huge, Object(huge)],
  ["JSSymbol", "key", symbol, Object(symbol)],
  ["JSObject", "object_value", () => {}, null],
  ["JSGlobal", "current", globalThis, foreign],
  ["JSNull", "empty", null, undefined],
  ["JSUndefined", "missing", undefined, null],
]
let web, native, createWeb
after(() => rmSync(dir, { recursive: true, force: true }))
before(async () => {
  const entry = join(dir, "slots.blood")
  const code =
    source +
    `
@derive(Copy)
/// @js opaque
pub struct JSValue { pub slot: u64 }
${cases.map(([type, name]) => `pub fn cast_${name}(v: JSValue) -> ${type} { ${type} { slot: v.slot } }`).join("\n")}
pub fn integer(input: JSBigInt) -> JSBigInt { input }
pub fn integers(items: Vec<JSBigInt>) -> Vec<JSBigInt> { items.clone() }
pub fn keys(items: Vec<JSSymbol>) -> Vec<JSSymbol> { items.clone() }
pub fn as_keys(items: Vec<JSValue>) -> Vec<JSSymbol> {
    let out = std.Vec.new<JSSymbol>()
    for item in items { out.push(JSSymbol { slot: item.slot }) }
    out
}
pub struct Entry { pub key: JSSymbol, pub data: JSObject }
pub fn entries(values: Vec<Entry>) -> Vec<Entry> { values.clone() }
pub fn stale() -> JSObject { JSObject { slot: 0u64 } }
pub fn bad_key(value: JSValue, consume: JSSymbol -> bool) -> bool {
    consume(JSSymbol { slot: value.slot })
}
`
  writeFileSync(entry, code)
  const wasm = buildWasm({ entry, outDir: join(dir, "web") })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  const bytes = readFileSync(wasm.binary)
  createWeb = () => instantiate(bytes)
  web = await createWeb()
  writeFileSync(
    entry,
    code +
      `
/// @js await
pub fn delayed_integer(value: JSBigInt, compute: JSBigInt -> JSBigInt) -> JSBigInt { compute(value) }
/// @js async
pub fn queued(values: Vec<Entry>) -> Vec<Entry> { values.clone() }
/// @js async
pub fn queued_cast(v: JSValue) -> JSGlobal { JSGlobal { slot: v.slot } }
/// @js await
pub fn delayed(obj: JSObject, fn_key: JSObject -> JSSymbol) -> JSSymbol { fn_key(obj) }
`,
  )
  native = require(build({ entry, outDir: join(dir, "native"), release: true }).binary)
})

for (const runtime of ["native", "web"]) {
  test(runtime + " checks identity and kind on both sides of a typed slot", () => {
    const api = runtime === "native" ? native : web
    for (const [, name, value, bad] of cases) {
      assert.equal(api[name](value), value)
      assert.equal(api["cast_" + name](value), value)
      assert.throws(() => api[name](bad), { code: "ERR_INVALID_ARG_TYPE" })
      assert.throws(() => api["cast_" + name](bad), { code: "ERR_BLOOD_VALUE" })
    }
    assert.throws(() => api.missing(), { code: "ERR_INVALID_ARG_COUNT" })
    assert.throws(() => api.stale(), { code: "ERR_BLOOD_VALUE" })
    assert.equal(api.object_value(foreign), foreign)
    assert.equal(api.object_value(globalThis), globalThis)
    for (const value of [undefined, 0, false, "x", 1n, symbol])
      assert.throws(() => api.object_value(value), { code: "ERR_INVALID_ARG_TYPE" })
    const proxy = new Proxy(
      {},
      {
        get() {
          throw new Error("uninspected")
        },
      },
    )
    assert.equal(api.object_value(proxy), proxy)
    assert.equal(api.current(globalThis), globalThis)
  })

  test(runtime + " preserves large signed bigints and rejects coercion", async () => {
    const api = runtime === "native" ? native : web
    const inputs = [0n, -huge, 1n << 64n, huge]
    assert.deepEqual(api.integers(inputs), inputs)
    for (const value of inputs) {
      assert.equal(
        api.applyIntegerTwice(value, (x) => x - 1n),
        value - 2n,
      )
    }
    const fake = {
      valueOf() {
        assert.fail("unexpected coercion")
      },
    }
    for (const invalid of [1, "1", Object(1n), fake]) {
      assert.throws(() => api.integers([huge, invalid]), { code: "ERR_INVALID_ARG_TYPE" })
      const caller = runtime === "native" ? native : await createWeb()
      let count = 0
      assert.throws(
        () =>
          caller.applyIntegerTwice(huge, () => {
            count++
            return invalid
          }),
        { code: "ERR_INVALID_ARG_TYPE" },
      )
      assert.equal(count, 1)
      if (runtime === "web") assert.throws(() => caller.integer(huge), { code: "ERR_BLOOD_CLOSED" })
      else assert.equal(caller.integer(huge), huge)
    }
    assert.equal(api.integer(huge), huge)
  })

  test(runtime + " validates typed array members, records and callback arguments", () => {
    const api = runtime === "native" ? native : web
    const value = { [symbol]: new Map() }
    assert.equal(api.keys([symbol])[0], symbol)
    assert.throws(() => api.keys([symbol, "x"]), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => api.as_keys([symbol, "x"]), { code: "ERR_BLOOD_VALUE" })
    const [entry] = api.entries([{ key: symbol, data: value }])
    assert.equal(entry.key, symbol)
    assert.equal(entry.data, value)
    assert.equal(
      api.read(value, symbol, (obj, key) => obj[key]),
      value[symbol],
    )
    assert.equal(
      api.bad_key(symbol, (key) => key === symbol),
      true,
    )
  })
}

test("the host validates callback results and worker replies in the caller's environment", async () => {
  const value = Object.create(null)
  assert.equal(await native.delayed_integer(-huge, async (x) => -x), huge)
  await assert.rejects(
    native.delayed_integer(huge, async () => 2),
    { code: "ERR_INVALID_ARG_TYPE" },
  )
  const [entry] = await native.queued([{ key: symbol, data: value }])
  assert.equal(entry.data, value)
  assert.equal(entry.key, symbol)
  await assert.rejects(native.queued([{ key: 1, data: value }]), { code: "ERR_INVALID_ARG_TYPE" })
  assert.equal(await native.queued_cast(globalThis), globalThis)
  await assert.rejects(native.queued_cast(foreign), { code: "ERR_BLOOD_VALUE" })
  assert.throws(() => native.read(value, symbol, () => 42), { code: "ERR_INVALID_ARG_TYPE" })
  assert.throws(() => native.bad_key(1, () => assert.fail("do not deliver an invalid argument")), {
    code: "ERR_BLOOD_VALUE",
  })
  assert.equal(
    await native.delayed(value, async (obj) => {
      assert.equal(obj, value)
      return symbol
    }),
    symbol,
  )
  await assert.rejects(
    native.delayed(value, async () => false),
    { code: "ERR_INVALID_ARG_TYPE" },
  )
})

test("typed wrapper declarations require exact markers and support strict TypeScript", () => {
  const entry = join(dir, "check.blood")
  for (const invalid of [
    source.replace("pub slot: u64", "pub slot: u32"),
    source.replace("@js symbol", "@js object"),
    source.replace("@js bigint", "@js symbol"),
    source.replace("JSUndefined { pub slot: u64 }", "JSUndefined { pub a: u64 }"),
  ]) {
    writeFileSync(entry, invalid)
    assert.throws(() => generateTypes({ entry }), /slot/)
  }
  writeFileSync(
    entry,
    "namespace normal\npub struct JSSymbol { pub id: u32 }\npub fn key(s:JSSymbol) -> JSSymbol { s }",
  )
  assert.match(generateTypes({ entry }), /interface JSSymbol/)
  writeFileSync(
    entry,
    "namespace normal\npub struct JSBigInt { pub id: u32 }\npub fn integer(x:JSBigInt) -> JSBigInt { x }",
  )
  assert.match(generateTypes({ entry }), /interface JSBigInt/)
  writeFileSync(
    join(dir, "app.mts"),
    `
import { key, object_value, delayed, current, entries, applyIntegerTwice } from "./native/index.js"
import { instantiate } from "./web/index.js"
const web = await instantiate(new Uint8Array())
const exact:bigint = applyIntegerTwice(1n << 128n, (x) => x + 1n)
const large:bigint[] = web.integers([exact, -exact])
// @ts-expect-error Numbers are separate from bigints.
web.integer(1)
// @ts-expect-error Callback replies must be bigint primitives.
applyIntegerTwice(0n, () => 0)
const s:symbol = key(Symbol())
const obj:object = object_value(()=>{})
const root:typeof globalThis = current(globalThis)
const symbols:symbol[] = web.keys([s])
const nil:null = web.empty(null)
const missing:undefined = web.missing(undefined)
const answer:symbol = await delayed(obj, async () => s)
entries([{key:s, data:obj}])
// @ts-expect-error A string cannot be a symbol.
key("x")
// @ts-expect-error Null cannot be an object.
web.object_value(null)
// @ts-expect-error An explicit undefined argument is required.
web.missing()
// @ts-expect-error A callback must return a symbol.
delayed(obj, async () => false)
`,
  )
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      "--strict",
      "--noEmit",
      "--target",
      "es2022",
      "--module",
      "nodenext",
      "app.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})
