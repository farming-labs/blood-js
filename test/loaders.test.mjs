import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

import { renderLoaders } from "../dist/loaders.js"
import { parseModule } from "../dist/signatures.js"

const mod = parseModule(`
namespace demo.math
pub fn add(a: i32, b: u32) -> i32 { 0 }
pub fn convert(input: [u8], name: str, id: u64) -> Vec<u8> { [] }
pub fn createRequire(enabled: bool) {}
`)
const binary = "math.darwin-arm64.node"
const files = renderLoaders(mod, new Set(["convert"]), binary)

function writeFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-loaders-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, "node_modules/demo.math")
  mkdirSync(root, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text)
  return { dir, root }
}

test("generated packages contain both entry points, declarations and the selected binary", () => {
  const pkg = JSON.parse(files["package.json"])
  assert.equal(pkg.name, "demo.math")
  assert.equal(pkg.main, "./index.cjs")
  assert.deepEqual(pkg.bloodJs, { binary })
  assert.deepEqual(
    pkg.files.toSorted(),
    ["index.js", "index.cjs", "index.d.ts", "index.d.cts", binary].toSorted(),
  )
  for (const mode of ["import", "require"]) {
    assert.equal(Object.keys(pkg.exports["."][mode])[0], "types")
  }
})

test("TypeScript resolves the native types in ESM and CommonJS consumers", (t) => {
  const { dir } = writeFixture(t)
  const checks = `
const sum: number = add(4, 5)
const promise: Promise<Uint8Array> = convert(new Uint8Array(), "海", 20n)
convert(new Uint8Array(), "海", 20n,new AbortController().signal)
// @ts-expect-error An async call requires a real AbortSignal.
convert(new Uint8Array(), "海", 20n,{aborted:true})
// @ts-expect-error Synchronous exports never accept a signal.
add(4,5,new AbortController().signal)
const value: void = createRequire(false)
// @ts-expect-error 64-bit integers require a bigint.
convert(new Uint8Array(), "test", 20)
// @ts-expect-error A number is required here.
add("4", 5)
`
  writeFileSync(
    join(dir, "app.mts"),
    'import { add, convert, createRequire } from "demo.math"\n' + checks,
  )
  writeFileSync(
    join(dir, "app.cts"),
    'import pkg = require("demo.math")\nconst { add, convert, createRequire } = pkg\n' + checks,
  )
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc")
  execFileSync(
    process.execPath,
    [
      tsc,
      "--strict",
      "--noEmit",
      "--skipLibCheck",
      "false",
      "--module",
      "nodenext",
      "--target",
      "es2022",
      "app.mts",
      "app.cts",
    ],
    { cwd: dir },
  )
})

test("a missing binary names the exact artifact and preserves the load failure", async (t) => {
  const { dir, root } = writeFixture(t)
  const require = createRequire(join(dir, "app.cjs"))
  writeFileSync(join(root, binary + ".js"), 'throw new Error("wrong file")')
  const verify = (error) => {
    assert.equal(error.code, "ERR_BLOOD_BINARY")
    assert.ok(error.message.includes(binary))
    assert.ok(error.message.includes(process.platform + "-" + process.arch))
    assert.ok(error.cause)
    assert.notEqual(error.cause.message, "wrong file")
    return true
  }
  assert.throws(() => require(root), verify)
  await assert.rejects(import(pathToFileURL(join(root, "index.js"))), verify)
})
