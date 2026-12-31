import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const require = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), "blood-text-"))
const entry = join(dir, "entry.blood")
const code = readFileSync(new URL("../examples/text.blood", import.meta.url), "utf8")
let native, web
after(() => rmSync(dir, { recursive: true, force: true }))
before(async () => {
  writeFileSync(entry, code)
  const wasm = buildWasm({ entry, outDir: join(dir, "web") })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  writeFileSync(
    entry,
    code +
      `
/// @js async
pub fn later(value:FilePath) -> FilePath { value.clone() }
/// @js async
pub fn delayed(value:UTF16String) -> UTF16String { value.clone() }
`,
  )
  native = require(build({ entry, outDir: join(dir, "out"), release: true }).binary)
})

for (const runtime of ["native", "web"]) {
  test(runtime + " preserves Latin-1 bytes and exact UTF-16 code units", () => {
    const api = runtime === "native" ? native : web
    for (const s of ["", "a\0ÿ", "éö\u0080".repeat(5000)]) {
      assert.equal(api.latin(s), s)
      assert.equal(api.wide(s), s)
    }
    for (const s of ["a\ud800\0\udc00海", "🦀".repeat(10000), "Ā"]) {
      assert.throws(() => api.latin(s), { code: "ERR_OUT_OF_RANGE" })
      assert.equal(api.wide(s), s)
      assert.deepEqual(
        api.units(s),
        Uint16Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)),
      )
    }
    assert.throws(() => api.wide(new Uint16Array()), { code: "ERR_INVALID_ARG_TYPE" })
  })
  test(runtime + " accepts local file URLs and attached UTF-8 byte views", () => {
    const api = runtime === "native" ? native : web
    assert.equal(api.file("relative file.txt"), "relative file.txt")
    assert.equal(api.file(new URL("file:///a%20b/%E6%B5%B7")), "/a b/海")
    assert.equal(api.file(new TextEncoder().encode("_a/海/").subarray(1, 6)), "a/海")
    for (const value of [
      new URL("https://example.test"),
      new URL("file:///abc%2fdef"),
      new URL("file://remote/a"),
      Uint8Array.of(0xff),
      new Uint8Array(new SharedArrayBuffer(1)),
      new Uint16Array(5),
      null,
      {},
      5,
      "invalid\0file",
    ]) {
      assert.throws(() => api.file(value))
    }
    assert.equal(api.file("ok"), "ok")
  })
}

test("worker calls own inputs and declarations distinguish path parameters and returns", async () => {
  const bytes = Buffer.from("abc")
  const pending = native.later(bytes)
  bytes.fill(0)
  assert.equal(await pending, "abc")
  assert.equal(await native.delayed("\ud800"), "\ud800")
  writeFileSync(
    join(dir, "app.mts"),
    `
import { file, latin, wide, units, later } from "./out/index.js"
import { instantiate } from "./web/index.js"
const local:string = file(new URL("file:///relative"))
const bytes:Promise<string> = later(new Uint8Array())
const other:Uint16Array=units(wide(latin("test")))
const api=await instantiate(new Uint8Array())
const text:string = api.file(local)
// @ts-expect-error The wrapper is a JS string.
api.wide({units:other})
// @ts-expect-error A plain object is not a path.
file({text:"file"})`,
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
  const types = generateTypes({ entry })
  assert.match(types, /wide\(value: string\): string/)
  assert.match(types, /file\(value: string \| globalThis\.Uint8Array \| globalThis\.URL\): string/)
  assert.match(
    types,
    /later\(value: string \| globalThis\.Uint8Array \| globalThis\.URL, .*\): Promise<string>/,
  )
  for (const [from, to] of [
    ["pub bytes: Vec<u8>", "pub bytes: Vec<i8>"],
    ["pub units", "pub broken"],
    ["pub text: str", "pub text: u64"],
  ]) {
    writeFileSync(entry, code.replace(from, to))
    assert.throws(() => generateTypes({ entry }), SyntaxError)
  }
  writeFileSync(entry, code.replace("/// @js utf16", ""))
  assert.match(generateTypes({ entry }), /interface UTF16String/)
})
