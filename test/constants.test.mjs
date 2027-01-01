import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { build, buildWasm, collectArtifacts, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-constants-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const entry = join(dir, "pages.blood")
writeFileSync(
  entry,
  readFileSync(new URL("../examples/constants.blood", import.meta.url), "utf8") +
    `
/// @js enum number
pub enum Level { Low, High }
pub enum Mode { Fast, Slow }
/// @js const
pub const LEVEL: Level = .High
/// @js const
pub const MODE: Mode = .Slow
/// @js const
pub const NAME: str = "ሰላም\\u{0}海 \\"quoted\\""
/// @js const
pub const EMPTY: str = ""
/// @js const
pub const LOWEST: i64 = -9223372036854775808
/// @js const
pub const HIGHEST: u64 = 18446744073709551615
/// @js const
pub const RATIO: f64 = 0.1
/// @js const
pub const SINGLE: f32 = 0.5
/// @js const
pub const OFF: bool = false
/// @js const
pub const ZERO: i8 = 0
/// @js const
pub const DERIVED: u32 = DEFAULT_SIZE * HIDDEN
const HIDDEN: u32 = 2
pub const UNMARKED: u32 = 7
/// This table stays in Blood.
pub const TABLE: [u16; 3] = [1, 2, 3]
pub fn hidden() -> u64 { UNMARKED.to_u64() + TABLE[0].to_u64() }
`,
)
const expected = {
  DEFAULT_SIZE: 20,
  MAX_TOTAL: 1n << 40n,
  LEVEL: 1,
  MODE: "Slow",
  NAME: 'ሰላም\0海 "quoted"',
  EMPTY: "",
  LOWEST: -(1n << 63n),
  HIGHEST: (1n << 64n) - 1n,
  RATIO: 0.1,
  SINGLE: 0.5,
  OFF: false,
  ZERO: 0,
  DERIVED: 40,
}
let native, web, output
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const wasm = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
})

for (const runtime of ["native", "web"]) {
  test(runtime + " exposes constants as read-only values", () => {
    const api = runtime === "native" ? native : web
    for (const [name, value] of Object.entries(expected)) {
      assert.ok(Object.is(api[name], value), name)
      assert.equal(Object.getOwnPropertyDescriptor(api, name).enumerable, true)
      assert.throws(() => {
        api[name] = 1
      }, TypeError)
    }
    for (const name of ["MAX_ITEMS", "HIDDEN", "UNMARKED", "TABLE"])
      assert.equal(Object.hasOwn(api, name), false, name)
    assert.equal(api.pageCount(41n, api.DEFAULT_SIZE), 3n)
    assert.throws(() => api.pageCount(api.MAX_TOTAL + 1n, 1), { code: "ERR_BLOOD_RESULT" })
    assert.equal(api.hidden(), 8n)
  })
}

test("loaders, source imports, workers and combined builds share the constants", async () => {
  const names = Object.keys(expected)
  assert.deepEqual(output.exports.filter((name) => name in expected).sort(), names.sort())
  const esm = await import(pathToFileURL(output.esm))
  const combined = collectArtifacts({ inputs: [output.outDir], outDir: join(dir, "combined") })
  for (const api of [require(output.cjs), esm, require(combined.cjs)])
    for (const name of names) assert.equal(api[name], expected[name])
  assert.throws(() => {
    require(output.cjs).DEFAULT_SIZE = 1
  }, TypeError)
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { DEFAULT_SIZE, MAX_TOTAL, NAME, pageCount } from ${JSON.stringify(pathToFileURL(entry).href)}
assert.deepEqual([DEFAULT_SIZE, MAX_TOTAL, NAME.length, pageCount(1n, DEFAULT_SIZE)], [20, 1n << 40n, 14, 1n])
`,
  ])
  const worker = new Worker(
    `require("node:worker_threads").parentPort.postMessage(require(${JSON.stringify(output.cjs)}).NAME)`,
    { eval: true },
  )
  assert.equal(await new Promise((resolve) => worker.once("message", resolve)), expected.NAME)
})

test("a loader and the collector refuse a package whose constants do not match", () => {
  const input = join(dir, "tampered")
  cpSync(output.outDir, input, { recursive: true })
  const path = join(input, "package.json")
  const manifest = JSON.parse(readFileSync(path, "utf8"))
  for (const constants of [["MISSING"], ["pageCount", "pageCount"], [1], [], "DEFAULT_SIZE"]) {
    writeFileSync(
      path,
      JSON.stringify({ ...manifest, bloodJs: { ...manifest.bloodJs, constants } }, null, 2) + "\n",
    )
    assert.throws(() => collectArtifacts({ inputs: [input], outDir: join(dir, "invalid") }), {
      code: "ERR_BLOOD_ARTIFACT",
      message: /Invalid constant exports/,
    })
  }
  const loader = join(input, "index.cjs")
  writeFileSync(loader, readFileSync(loader, "utf8").replaceAll("DEFAULT_SIZE", "MISSING"))
  assert.throws(
    () => require(loader),
    (error) =>
      error.code === "ERR_BLOOD_BINARY" &&
      error.cause.message === "Missing native constant MISSING.",
  )
})

test("a file can export constants without a function", async () => {
  const entry = join(dir, "limits.blood")
  writeFileSync(entry, "namespace limits\n/// @js const\npub const MAX: u8 = 255\n")
  const addon = build({ entry, outDir: join(dir, "limits") })
  assert.deepEqual(addon.exports, ["MAX"])
  assert.equal((await import(pathToFileURL(addon.esm))).MAX, 255)
  const wasm = buildWasm({ entry, outDir: join(dir, "limits-web") })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  assert.deepEqual({ ...(await instantiate(readFileSync(wasm.binary))) }, { MAX: 255 })
})

test("declarations describe read-only constants with their documentation", () => {
  const types = generateTypes({ entry })
  assert.equal(readFileSync(output.types, "utf8"), types)
  assert.match(
    types,
    /\* The page size when a caller has no preference\.\n \*\/\nexport declare const DEFAULT_SIZE: number\n/,
  )
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { DEFAULT_SIZE, MAX_TOTAL, NAME, OFF, LEVEL, MODE, pageCount, type Mode } from "./native/index.js"
import { instantiate } from "./web/index.js"
const size: number = DEFAULT_SIZE
const total: bigint = MAX_TOTAL
const name: string = NAME
const off: boolean = OFF
const level: 0 | 1 = LEVEL
const mode: Mode = MODE
const pages: bigint = pageCount(total, size)
const web = await instantiate(new Uint8Array())
const same: number = web.DEFAULT_SIZE
// @ts-expect-error A constant cannot be reassigned.
web.DEFAULT_SIZE = 1
// @ts-expect-error A constant is a value, not a function.
DEFAULT_SIZE()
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

test("unsupported constant declarations fail at the source line", () => {
  const parse = (declaration, marker = "@js const") =>
    parseModule(
      `namespace bad\npub struct Point { pub x: i32 }\npub fn used() -> i32 { 1 }\n/// ${marker}\n${declaration}\n`,
      "bad.blood",
    )
  for (const type of ["[u16; 3]", "Point", "Vec<u8>", "Option<i32>", "(i32, i32)", "()"])
    assert.throws(
      () => parse(`pub const VALUE: ${type} = 1`),
      /bad\.blood:5:18: Use a scalar, string or fieldless enum for an exported constant/,
      type,
    )
  const value = "pub const A: i32 = 1"
  const taken = {
    used: /Duplicate export 'used'/,
    Store: /A class already uses this export/,
    Level: /Another binding already uses this enum export/,
    getReference: /JSReference binding already exports/,
  }
  const declarations = `
/// @js enum
pub enum Level { Low, High }
/// @js reference
pub struct JSReference { pub slot: u64 }
pub struct Store { priv size: i32 }
pub fn Store.new() -> Store { Store { size: 0 } }
`
  for (const [name, message] of Object.entries(taken)) {
    assert.throws(() => parse(value.replace("A", name) + declarations), message)
    assert.throws(() => parse(value + declarations, "@js const name=" + name), message)
  }
  assert.throws(() => parse("pub const Point.MAX: i32 = 1"), /bad\.blood:5:16: Use a plain name/)
  assert.throws(() => parse("pub const delete: i32 = 1"), /reserved/)
  assert.throws(() => parse(value, "@js const name=delete"), /bad\.blood:5:11: Rename 'delete'/)
  assert.throws(() => parse("pub const A = 1"), /Expected ':'/)
  for (const marker of ["@js const const", "@js const name=a-b", "@js constant"])
    assert.throws(() => parse(value, marker), /bad\.blood:4:1: Use `\/\/\/ @js async/, marker)
  for (const marker of ["@js name=B", "@js const async", "@js const get", "@js types=i32"])
    assert.throws(() => parse(value, marker), /bad\.blood:5:1: Use `\/\/\/ @js const/, marker)
  assert.throws(() => parse("pub fn other() -> i32 { 1 }"), /Put `@js const` above a `pub const`/)
  const mod = parse(
    "pub const A: i32 = 1\n/// @js const name=used\npub const B: i32 = 1".replace("used", "C"),
  )
  assert.deepEqual(
    mod.functions.map((fn) => [fn.name, fn.bloodName, !!fn.constant]),
    [
      ["used", undefined, false],
      ["A", undefined, true],
      ["C", "B", true],
    ],
  )
  const unmarked = parseModule("namespace ok\npub const A: [u8; 1] = [1]\npub fn b() -> i32 { 1 }")
  assert.deepEqual(
    unmarked.functions.map((fn) => fn.name),
    ["b"],
  )
})

test("a constant cannot be selected for a worker", () => {
  assert.throws(() => build({ entry, outDir: join(dir, "async"), async: ["DEFAULT_SIZE"] }), {
    code: "ERR_BLOOD_ASYNC",
    message: /Unknown async export 'DEFAULT_SIZE'/,
  })
})
