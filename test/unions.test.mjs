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

const dir = mkdtempSync(join(tmpdir(), "blood-js-unions-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const entry = join(dir, "choices.blood")
const example = readFileSync(new URL("../examples/unions.blood", import.meta.url), "utf8")
writeFileSync(
  entry,
  example +
    `
@derive(Copy)
/// @js symbol
pub struct JSSymbol { pub slot: u64 }
@derive(Copy)
/// @js undefined
pub struct JSUndefined { pub slot: u64 }
/// @js union
pub enum Value {
    Label(str)
    Count(i64)
    Missing
    Row { item: Input }
    Key(JSSymbol)
    Absent(JSUndefined)
}
/// @js union
pub enum Payload { Bytes(Vec<u8>), Number(u32), Empty }
pub fn snapshot(input:Payload) -> Payload { input.clone() }
pub enum Wrapped { Choice(Input), None }
pub fn echoValue(input:Value) -> Value { input.clone() }
pub fn rows(input:Vec<Value>)->Vec<Value> { input.clone() }
pub fn wrap(input:Input) -> Wrapped { .Choice(input.clone()) }
pub fn unchanged(input:Wrapped) -> Wrapped { input.clone() }
`,
)
let node, web, out
before(async () => {
  out = build({ entry, outDir: join(dir, "native"), release: true, async: ["rows", "snapshot"] })
  node = require(out.binary)
  const w = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
})
for (const target of ["node", "web"]) {
  test(target + " selects one variant by type without coercion or a tag", () => {
    const api = target === "node" ? node : web
    for (const [value, label] of [
      ["ሰላም", "ሰላም"],
      [42, "42"],
      [false, "no"],
      [true, "yes"],
      [null, "empty"],
    ])
      assert.equal(api.describeInput(value), label)
    assert.equal(api.toggle(true), false)
    assert.equal(api.toggle(null), 0)
    assert.equal(api.toggle("a\0b"), "a\0b")
    assert.equal(api.toggle(4294967295), 4294967295)
    for (const bad of [undefined, Symbol(), {}, { tag: "Count", value: 3 }, 1n, []])
      assert.throws(() => api.toggle(bad), { code: "ERR_INVALID_ARG_TYPE" })
    for (const bad of [NaN, -1, 1.5, 2 ** 32])
      assert.throws(() => api.toggle(bad), { code: "ERR_OUT_OF_RANGE" })
    assert.deepEqual(api.wrap(42), { tag: "Choice", value: 42 })
    assert.deepEqual(api.unchanged({ tag: "Choice", value: null }), { tag: "Choice", value: null })
    assert.throws(() => api.unchanged(42), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(api.toggle(false), true)
  })
  test(target + " preserves null, undefined, symbol identity and nested payloads", async () => {
    const api = target === "node" ? node : web
    let reads = 0
    const row = {
      get tag() {
        throw new Error("unexpected tag read")
      },
      get item() {
        reads++
        return "ok"
      },
    }
    assert.deepEqual(api.echoValue(row), { item: "ok" })
    assert.equal(reads, 1)
    const key = Symbol()
    for (const value of [null, undefined, key, -9223372036854775808n, { item: null }, ""])
      assert.deepEqual(api.echoValue(value), value)
    const bytes = Uint8Array.of(11, 22, 33, 44)
    const copy = api.snapshot(bytes.subarray(1, 3))
    bytes.fill(0)
    assert.deepEqual([...(await copy)], [22, 33])
    assert.equal(await api.snapshot(null), null)
    assert.equal(await api.snapshot(42), 42)
    await assert.rejects(async () => api.snapshot(new Int16Array(0)), {
      code: "ERR_INVALID_ARG_TYPE",
    })
    const original = [null, key, undefined, { item: true }, -42n, "hello"]
    const result = api.rows(original)
    original[3].item = false
    assert.deepEqual(await result, [null, key, undefined, { item: true }, -42n, "hello"])
    await assert.rejects(async () => api.rows([{ item: 1.5 }]), { code: "ERR_OUT_OF_RANGE" })
    assert.throws(() => api.echoValue({}), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => api.echoValue(9223372036854775808n), { code: "ERR_OUT_OF_RANGE" })
  })
}
test("the loaders, direct imports and declarations use the same union types", async () => {
  assert.equal(require(out.cjs).toggle(false), true)
  assert.equal((await import(pathToFileURL(out.esm))).describeInput(null), "empty")
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
    import assert from "node:assert/strict"
    import {toggle} from ${JSON.stringify(pathToFileURL(entry).href)}
    assert.equal(toggle(true),false)
  `,
  ])
  assert.equal(
    readFileSync(out.types, "utf8"),
    generateTypes({ entry, async: ["rows", "snapshot"] }),
  )
  writeFileSync(
    join(dir, "consumer.mts"),
    `
    import {toggle,echoValue,rows, type Input,type Value} from "./native/index.js"
    import {instantiate} from "./web/index.js"
    const a: Input=toggle(false)
    const b: string | number | boolean | null=toggle(null)
    const c: Value=echoValue({item:3})
    const d: Promise<Value[]>=rows([null,undefined,Symbol(),0n])
    const web=await instantiate(new Uint8Array())
    const e: Input=web.toggle(42)
    // @ts-expect-error Explicit values only.
    toggle(undefined)
    // @ts-expect-error The outer object is not a tagged enum.
    echoValue({tag:"Label",value:"hello"})
    // @ts-expect-error Only bigint is accepted here.
    web.echoValue(42)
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
    { cwd: dir },
  )
})
test("ambiguous union declarations fail before compilation", () => {
  for (const body of [
    "A(i32), B(f32)",
    "A, B, C(str)",
    "A, B",
    "A(str)",
    "A(i64), B(u64)",
    "A(Option<str>), B",
    "A(Vec<u8>), B {n:i32}",
    "A(std.json.Value), B(str)",
    "A(Input), B(bool)",
  ]) {
    assert.throws(
      () => parseModule(example + "\n/// @js union\npub enum Bad { " + body + " }"),
      /union/i,
    )
  }
  for (const bad of [
    "/// @js union\npub struct Bad { pub n:i32 }",
    "/// @js union number\npub enum Bad { A, B(str) }",
  ])
    assert.throws(() => parseModule(example + "\n" + bad), SyntaxError)
})
