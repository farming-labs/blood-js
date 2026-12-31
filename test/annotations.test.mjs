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

const entry = fileURLToPath(new URL("../examples/tasks.blood", import.meta.url))
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-annotations-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test("a source annotation selects the same public name and worker in every Node entry", async (t) => {
  const dir = fixture(t)
  const out = build({ entry, outDir: join(dir, "addon"), release: true })
  assert.deepEqual(out.exports, ["applyTwice", "addOne"])
  const raw = createRequire(import.meta.url)(out.binary)
  const esm = await import(pathToFileURL(out.esm))
  assert.equal(esm.applyTwice, raw.applyTwice)
  assert.equal(raw.apply_twice, undefined)
  const result = raw.applyTwice(40, raw.addOne)
  assert.ok(result instanceof Promise)
  assert.equal(await result, 42)
  assert.equal(raw.addOne(1), 2)
  assert.equal(readFileSync(out.types, "utf8"), generateTypes({ entry }))
  assert.match(generateTypes({ entry }), /Apply a JavaScript transformation twice/)
  assert.doesNotMatch(generateTypes({ entry }), /@js|apply_twice/)
  assert.match(generateTypes({ entry, async: ["addOne"] }), /addOne\(.*\): Promise<number>/)
  assert.throws(() => generateTypes({ entry, async: ["add_one"] }), { code: "ERR_BLOOD_ASYNC" })
  assert.throws(() => buildWasm({ entry, outDir: join(dir, "wasm") }), { code: "ERR_BLOOD_ASYNC" })
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
    import {applyTwice,addOne} from "./examples/tasks.blood"
    import assert from "node:assert/strict"
    const p=applyTwice(40,addOne)
    assert.ok(p instanceof Promise)
    assert.equal(await p,42)
    await assert.rejects(applyTwice(40,addOne,AbortSignal.abort()),{code:"ERR_BLOOD_CANCELLED"})
  `,
  ])
})

test("JS aliases work for methods and browser exports while documentation stays inert", async (t) => {
  const dir = fixture(t)
  const source = readFileSync(
    new URL("../examples/counter.blood", import.meta.url),
    "utf8",
  ).replace(
    "pub fn Counter.add",
    "/// Increase by an amount.\n/// @js name=increaseBy\npub fn Counter.add",
  )
  const file = join(dir, "test.blood")
  writeFileSync(
    file,
    source +
      `
/// A comment containing */ and an @example.
/// @js name=doubleIt
pub fn double_it(x:i32) -> i32 { x*2 }
`,
  )
  const native = build({ entry: file, outDir: join(dir, "native") })
  const web = buildWasm({ entry: file, outDir: join(dir, "web") })
  for (const mod of [
    createRequire(import.meta.url)(native.binary),
    await (await import(pathToFileURL(web.esm))).instantiate(readFileSync(web.binary)),
  ]) {
    const c = new mod.Counter(20)
    assert.equal(c.increaseBy(22), 42)
    assert.equal(c.add, undefined)
    c.dispose()
    assert.equal(mod.doubleIt(21), 42)
  }
  for (const path of [native.types, web.types]) {
    const text = readFileSync(path, "utf8")
    assert.match(text, /Increase by an amount/)
    assert.match(text, /doubleIt\(/)
    assert.doesNotMatch(text, /containing \*\//)
  }
})

test("misconfigured JS directives give source locations and cannot hide another binding", () => {
  for (const directive of [
    "",
    "name=then",
    "name=__proto__",
    "name=class",
    "name=x.y",
    "async async",
    "unknown",
    "name=a name=b",
    "name=second",
  ]) {
    assert.throws(
      () =>
        parseModule(
          "namespace demo\n/// @js " + directive + "\npub fn first() {}\npub fn second() {}",
          "input.blood",
        ),
      /input.blood:\d+:\d+:/,
    )
  }
  const counter = readFileSync(new URL("../examples/counter.blood", import.meta.url), "utf8")
  for (const [name, settings] of [
    ["new", "name=make"],
    ["value", "async"],
    ["value", "name=dispose"],
    ["value", "name=add"],
  ]) {
    assert.throws(
      () =>
        parseModule(
          counter.replace(
            "pub fn Counter." + name,
            "/// @js " + settings + "\npub fn Counter." + name,
          ),
        ),
      SyntaxError,
    )
  }
  const mod = parseModule(
    "namespace demo\n// @js async\npub fn normal() {}\n/// @js async\n\npub fn apart() {}",
  )
  assert.equal(
    mod.functions.some((fn) => fn.async),
    false,
  )
})
