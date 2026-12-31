import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-object-"))
const entry = join(dir, "entry.blood")
const require = createRequire(import.meta.url)
let addon, web
before(async () => {
  const source =
    readFileSync(new URL("../examples/objects.blood", import.meta.url), "utf8") +
    `
pub struct Event { pub payload: JSValue, pub code: i32 }
pub fn echo(event:Event) -> Event { event.clone() }
pub fn inspect(x:JSValue, size:JSValue -> u64) -> u64 { size(x) }
pub fn twice(x:JSValue, f:JSValue -> JSValue) -> JSValue { f(f(x)) }
pub fn raw(x:JSValue) -> u64 { x.slot }
pub fn invalid(slot:u64) -> JSValue { JSValue {slot} }
`
  writeFileSync(entry, source)
  const wasm = buildWasm({ entry, outDir: join(dir, "web") })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  writeFileSync(
    entry,
    source +
      `
/// @js async
pub fn pool(x:JSValue, f:JSValue -> JSValue) -> JSValue { f(x) }
/// @js await
pub fn later(x:JSValue, f:JSValue -> JSValue) -> JSValue { f(f(x)) }
`,
  )
  addon = require(build({ entry, outDir: join(dir, "native"), release: true }).binary)
})
after(() => rmSync(dir, { recursive: true, force: true }))

for (const platform of ["native", "web"])
  test(platform + " passes JS values by identity and checks the owning invocation", () => {
    const m = platform === "web" ? web : addon
    const cyclic = {}
    cyclic.self = cyclic
    const target = Object.create(null)
    const proxy = new Proxy(target, {
      get() {
        throw new Error("read")
      },
    })
    for (const value of [
      null,
      undefined,
      false,
      0,
      -0,
      NaN,
      "",
      Symbol("tag"),
      () => {},
      new Date(),
      new Map(),
      new Set(),
      1n,
      cyclic,
      proxy,
      Uint8Array.of(1),
      [1, 2],
    ]) {
      assert.ok(Object.is(m.choose(null, value, false), value))
      assert.ok(Object.is(m.echo({ payload: value, code: 42 }).payload, value))
      assert.ok(
        Object.is(
          m.project({ name: value }, (object, key) => object[key]),
          value,
        ),
      )
      assert.ok(
        Object.is(
          m.twice(value, (x) => x),
          value,
        ),
      )
    }
    assert.equal(
      m.inspect(new Set([1, 2, 3]), (s) => BigInt(s.size)),
      3n,
    )
    const old = m.raw(cyclic)
    for (const slot of [0n, old, (1n << 64n) - 1n])
      assert.throws(() => m.invalid(slot), { code: "ERR_BLOOD_VALUE" })
    assert.equal(m.choose(cyclic, {}, true), cyclic)
  })

test("async callbacks keep JS values in the caller's environment and release them on abort", async () => {
  await Promise.all(
    Array.from({ length: 12 }, async (_, i) => {
      const original = new Map([[i, i]])
      assert.equal(await addon.pool(original, (value) => value), original)
      const result = await addon.later(original, async (value) => {
        assert.equal(value, original)
        await new Promise((resolve) => setImmediate(resolve))
        value.set(i, value.get(i) + 1)
        return value
      })
      assert.equal(result, original)
      assert.equal(original.get(i), i + 2)
    }),
  )
  const ctl = new AbortController()
  const obj = {}
  await assert.rejects(
    addon.later(
      obj,
      async (x) => {
        ctl.abort()
        return x
      },
      ctl.signal,
    ),
    { code: "ERR_BLOOD_CANCELLED" },
  )
  const reason = new Error("read")
  await assert.rejects(
    addon.later(obj, async () => {
      throw reason
    }),
    (x) => x === reason,
  )
  assert.equal(await addon.later(obj, async (x) => x), obj)
})

test("TypeScript requires narrowing an opaque value and invalid declarations fail early", () => {
  const source = readFileSync(entry, "utf8")
  writeFileSync(
    join(dir, "app.mts"),
    `
import { later, project } from "./native/index.js"
import { instantiate } from "./web/index.js"
const raw:Promise<unknown>=later(new Map(),async x=>x)
const name:unknown=project({name:"hello"},(x,k)=>x)
const api=await instantiate(new Uint8Array())
// @ts-expect-error A value can be any JS type.
const n:number=api.choose(1,2,true)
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
      "app.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
  for (const replace of ["pub slot:u32", "pub x:u64", "pub slot:u64, pub y:u64"]) {
    writeFileSync(entry, source.replace("pub slot: u64", replace))
    assert.throws(() => generateTypes({ entry }), /slot/)
  }
})
