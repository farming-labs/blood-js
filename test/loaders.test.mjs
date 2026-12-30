import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

import { renderLoaders, renderWasmLoaders } from "../dist/loaders.js"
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

test("Blood declarations never shadow host types or merge with the WebAssembly API", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-names-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const names = parseModule(`
namespace names
pub enum Promise { Open, Paid(u64) }
pub struct Uint8Array { pub size:u64 }
pub struct Bindings { pub status:Promise, pub info:Uint8Array, pub data:Vec<u8> }
pub fn echo(x: Bindings) -> Bindings { x.clone() }
`)
  for (const [name, files] of Object.entries({
    node: renderLoaders(names, new Set(["echo"]), binary),
    web: renderWasmLoaders(names, "names.wasm"),
  })) {
    mkdirSync(join(dir, name))
    for (const [file, data] of Object.entries(files)) writeFileSync(join(dir, name, file), data)
  }
  writeFileSync(
    join(dir, "app.mts"),
    `
import { echo, type Bindings, type Promise as State } from "./node/index.js"
import { instantiate, type Bindings as Input } from "./web/index.js"
const status:State={tag:"Paid",value:42n}
const data:Bindings={status,info:{size:1n},data:Uint8Array.of(42)}
const result:Promise<Bindings>=echo(data)
const web=await instantiate(new Uint8Array())
const copy:Input=web.echo(data)
// @ts-expect-error A host byte view is distinct from a Blood record.
echo({...data,data:data.info})
// @ts-expect-error The instance exposes functions, not record fields.
web.status
`,
  )
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc")
  execFileSync(
    process.execPath,
    [tsc, "--strict", "--noEmit", "--module", "nodenext", "--target", "es2022", "app.mts"],
    { cwd: dir, encoding: "utf8", stdio: "inherit" },
  )
  assert.match(renderWasmLoaders(mod, "math.wasm")["index.d.ts"], /export interface Bindings \{/)
})
