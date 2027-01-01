import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const example = fileURLToPath(new URL("../examples/generics.blood", import.meta.url))
const require = createRequire(import.meta.url)
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-generics-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("generic free functions generate concrete native and WebAssembly exports", async (t) => {
  const dir = fixture(t)
  const entry = join(dir, "generics.blood")
  writeFileSync(
    entry,
    readFileSync(example, "utf8") +
      `
pub struct Reading { pub label:str, pub count:u64 }
pub struct Value { pub id:u32 }
/// @js types=Reading name=copyReading
/// @js types=(str,bool) name=copyPair
/// @js types=Option<Vec<u8>> name=copyOptional
/// @js types=Vec<Vec<u8>> name=copyRows
/// @js types=std.json.Value name=copyJson
/// @js types=Map<str,std.BTreeSet<u32>> name=copySorted
/// @js types=(Value,Vec<std.json.Value>) name=copyBoth
pub fn duplicate<T: Clone>(x:T) -> T { x.clone() }

/// @js types=Vec<i32> name=copyColumns
/// @js types=Option<Vec<i32>> name=copyNullableColumns
pub fn columns<T: Clone>(items: Vec<T>) -> Vec<T> { items.clone() }

/// @js types=i32 name=apply
/// @js types=Vec<Value> name=applyRows
pub fn run<T>(x:T, f:T -> T) -> T { f(x) }

/// @js types=i32,str
pub fn checked<T:Clone,E:Clone>(ok:bool, value:T, problem:E) -> Result<T,E> {
    if ok { .Ok(value.clone()) } else { .Err(problem.clone()) }
}
`,
  )
  const n = build({ entry, outDir: join(dir, "native"), release: true })
  const raw = require(n.binary)
  const w = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  const web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
  assert.deepEqual(n.exports, [
    "copyInt",
    "copyText",
    "copyWords",
    "swap",
    "copySamples",
    "absent",
    "copyReading",
    "copyPair",
    "copyOptional",
    "copyRows",
    "copyJson",
    "copySorted",
    "copyBoth",
    "copyColumns",
    "copyNullableColumns",
    "apply",
    "applyRows",
    "checked",
  ])
  assert.deepEqual(w.exports, n.exports)
  assert.equal(raw.copyInt, require(n.cjs).copyInt)
  assert.equal(raw.copyText, (await import(pathToFileURL(n.esm))).copyText)
  for (const m of [raw, web]) {
    assert.equal(m.copyInt(42), 42)
    assert.equal(m.copyText("ሰላም\0"), "ሰላም\0")
    assert.deepEqual(m.copyWords(Uint16Array.of(1, 65535)), Uint16Array.of(1, 65535))
    assert.deepEqual(m.swap(42n, "text"), ["text", 42n])
    assert.deepEqual(m.copySamples(Int16Array.of(-5, 1)), Int16Array.of(-5, 1))
    assert.equal(m.absent(), null)
    assert.deepEqual(m.copyReading({ label: "count", count: 42n }), { label: "count", count: 42n })
    assert.deepEqual(m.copyPair(["", false]), ["", false])
    assert.deepEqual([...m.copyOptional(Uint8Array.of(255))], [255])
    assert.equal(m.copyOptional(null), null)
    const [row] = m.copyRows([Uint8Array.of(0, 255)])
    assert.deepEqual([...row], [0, 255])
    assert.deepEqual(m.copyJson({ a: [1, null] }), { a: [1, null] })
    assert.deepEqual(m.copySorted({ a: new Set([2, 1]) }), { a: new Set([1, 2]) })
    assert.deepEqual(m.copyBoth([{ id: 1 }, ["x", 2]]), [{ id: 1 }, ["x", 2]])
    const values = [Int32Array.of(42), new Int32Array()]
    assert.deepEqual(m.copyColumns(values), values)
    assert.deepEqual(m.copyNullableColumns([null, ...values]), [null, ...values])
    assert.throws(() => m.copyColumns([null]), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(
      m.apply(41, (n) => n + 1),
      42,
    )
    assert.deepEqual(
      m.applyRows([{ id: 1 }], (rows) => [...rows, { id: 2 }]),
      [{ id: 1 }, { id: 2 }],
    )
    assert.throws(() => m.checked(false, 42, "invalid"), {
      code: "ERR_BLOOD_RESULT",
      message: "invalid",
    })
    assert.equal(m.checked(true, 42, "ok"), 42)
    assert.throws(() => m.copyInt(2 ** 31), { code: "ERR_OUT_OF_RANGE" })
    assert.throws(() => m.copyWords(new Int16Array(2)), { code: "ERR_INVALID_ARG_TYPE" })
  }
  const declarations = generateTypes({ entry })
  assert.equal(readFileSync(n.types, "utf8"), declarations)
  assert.doesNotMatch(declarations, /@js|types=|<T>/)
  assert.equal(declarations.match(/Copy the supplied value/g).length, 3)
  writeFileSync(
    join(dir, "app.mts"),
    `
import {copyInt, copyText, swap, absent, copyReading, copyOptional, type Reading} from "./native/index.js"
import {instantiate} from "./web/index.js"
const n:number=copyInt(42)
const s:string=copyText("text")
const a:number|null=absent()
const pair:[string,bigint]=swap(42n,"text")
const value:Reading=copyReading({label:"count",count:42n})
const bytes:Uint8Array|null=copyOptional(null)
const web=await instantiate(new Uint8Array())
const view:Int16Array=web.copySamples(Int16Array.of(0))
const columns:(Int32Array|null)[]=web.copyNullableColumns([null,new Int32Array()])
// @ts-expect-error A non-nullable column needs a typed array.
web.copyColumns([null])
// @ts-expect-error Concrete string specializations require strings.
copyText(1)
// @ts-expect-error The first parameter must be a bigint.
web.swap(42,"wrong")
// @ts-expect-error Each typed view has a distinct element type.
web.copySamples(new Float32Array(1))
`,
  )
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      "--module",
      "nodenext",
      "--target",
      "es2022",
      "--strict",
      "--noEmit",
      "app.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})

test("async selection belongs to the specific JS export", async (t) => {
  const dir = fixture(t)
  const entry = join(dir, "mixed.blood")
  writeFileSync(
    entry,
    readFileSync(example, "utf8").replace("@js types=str", "@js async types=str"),
  )
  const native = build({ entry, outDir: join(dir, "native"), async: ["copyWords"] })
  const m = require(native.binary)
  assert.equal(m.copyInt(7), 7)
  const text = m.copyText("a")
  assert.ok(text instanceof Promise)
  assert.equal(await text, "a")
  const data = Uint16Array.of(42)
  const pending = m.copyWords(data)
  data.fill(0)
  assert.deepEqual(await pending, Uint16Array.of(42))
  await assert.rejects(m.copyText("x", AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  assert.throws(() => buildWasm({ entry, outDir: join(dir, "web") }), { code: "ERR_BLOOD_ASYNC" })
  assert.throws(() => generateTypes({ entry, async: ["copy"] }), { code: "ERR_BLOOD_ASYNC" })
})

test("direct source imports expose each concrete alias", () => {
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
    import assert from "node:assert/strict"
    import { copyInt, copyText, swap, absent } from "./examples/generics.blood"
    assert.equal(copyInt(42),42)
    assert.equal(copyText("test"),"test")
    assert.deepEqual(swap(42n,"answer"),["answer",42n])
    assert.equal(absent(),null)
  `,
  ])
})

test("the Blood compiler enforces trait bounds before replacing a working addon", (t) => {
  const dir = fixture(t)
  const entry = join(dir, "constrained.blood")
  const outDir = join(dir, "native")
  const source = "namespace constrained\n/// @js types=i32\npub fn duplicate<T: Copy>(x:T)->T{x}"
  writeFileSync(entry, source)
  const previous = build({ entry, outDir })
  const binary = readFileSync(previous.binary)
  writeFileSync(entry, source.replace("types=i32", "types=str"))
  assert.throws(() => build({ entry, outDir }), { code: "ERR_BLOOD_BUILD", message: /Copy/ })
  assert.deepEqual(readFileSync(previous.binary), binary)
  assert.equal(require(previous.binary).duplicate(42), 42)
})

test("ambiguous and invalid generic declarations report the source location", () => {
  for (const code of [
    "pub fn f<T>(x:T) -> T {}",
    "/// @js types=i32\npub fn f(x:i32) {}",
    "/// @js types=\npub fn f<T>(x:T) {}",
    "/// @js types=i32\npub fn f<T,U>(x:T) {}",
    "/// @js types=i32,str\npub fn f<T>(x:T) {}",
    "/// @js types=i32\npub fn f<T,T>(x:T) {}",
    "/// @js types=Vec<Vec<[u8]>>\npub fn f<T>(x:T) {}",
    "/// @js types=[u8]\npub fn f<T>(x:T) {}",
    "/// @js types=unknown\npub fn f<T>(x:T) {}",
    "/// @js types=std.Duration\npub fn f<T>(x:T) {}",
    "/// @js types=json.Value\npub fn f<T>(x:T) {}",
    "/// @js types=i32//x\npub fn f<T>(x:T) {}",
    "/// @js types=i32)\npub fn f<T>(x:T) {}",
    "/// @js types=i32\n/// @js types=str\npub fn f<T>(x:T) {}",
    "/// @js types=i32 name=one\n/// @js types=str name=one\npub fn f<T>(x:T) {}",
    "/// @js types=i32 name=one\npub fn f<T>(x:T) {}\npub fn one(){}",
    "/// @js types=Option<Vec<i32>>\npub fn f<T>(x:Option<T>) {}",
    "/// @js types=i32,bool\npub fn f<T,E>(x:T)->Result<T,E> {}",
    "/// @js types=i32 name=initial\npub fn f<T>(x:T){}\n/// @js types=str name=second\npub fn f<U>(x:U){}",
    "/// @js types=i32\n/// @js name=x\npub fn f<T>(x:T) {}",
  ])
    assert.throws(
      () => parseModule("namespace demo\n" + code, "demo.blood"),
      /demo\.blood:\d+:\d+:/,
      code,
    )
})
