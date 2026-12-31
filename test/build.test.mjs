import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { build } from "@farming-labs/blood-js"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "blood-js-build-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entry = join(root, "math.blood")
  const options = { entry, outDir: join(root, "dist") }
  function setAnswer(value) {
    writeFileSync(entry, `namespace math\npub fn answer() -> i32 { ${value} }`)
  }
  setAnswer(42)
  return { root, options, setAnswer }
}

test("invalid options and unknown async exports fail before creating output", (t) => {
  const { root, options } = fixture(t)
  for (const [overrides, code, message] of [
    [{ entry: "main.js" }, "ERR_BLOOD_ENTRY", /\.blood/],
    [{ outDir: "   " }, "ERR_BLOOD_OUTPUT", /output/i],
    [{ release: "false" }, "ERR_BLOOD_OPTION", /release/],
    [{ async: "answer" }, "ERR_BLOOD_OPTION", /async/],
    [{ async: ["missing"] }, "ERR_BLOOD_ASYNC", /missing.*answer/],
  ]) {
    assert.throws(() => build({ ...options, ...overrides }), { name: "BuildError", code, message })
  }
  assert.deepEqual(readdirSync(root), ["math.blood"])
})

test("a missing entry identifies the source path", (t) => {
  const { root, options } = fixture(t)
  assert.throws(() => build({ ...options, entry: join(root, "missing.blood") }), {
    name: "BuildError",
    code: "ERR_BLOOD_ENTRY",
    message: /missing\.blood/,
  })
  assert.deepEqual(readdirSync(root), ["math.blood"])
})

for (const [key, code] of [
  ["BLOOD_BIN", "ERR_BLOOD_TOOL"],
  ["NODE_INCLUDE_DIR", "ERR_NODE_HEADERS"],
]) {
  test(`a missing toolchain component names ${key} and cleans up the build`, (t) => {
    const { root, options } = fixture(t)
    const original = process.env[key]
    t.after(() => {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    })
    process.env[key] = join(root, "missing")
    assert.throws(() => build(options), { name: "BuildError", code, message: new RegExp(key) })
    assert.deepEqual(readdirSync(root), ["math.blood"])
  })
}

test("build refuses an unrelated output directory or a symlink to an empty one", (t) => {
  const { root, options } = fixture(t)
  const target = join(root, "target")
  mkdirSync(target)
  symlinkSync(target, options.outDir)
  assert.throws(() => build(options), { code: "ERR_BLOOD_OUTPUT" })
  assert.deepEqual(readdirSync(target), [])
  const file = join(target, "index.js")
  writeFileSync(file, "keep me")
  assert.throws(() => build({ ...options, outDir: target }), { code: "ERR_BLOOD_OUTPUT" })
  assert.equal(readFileSync(file, "utf8"), "keep me")
})

test("a different or malformed addon marker prevents replacement", (t) => {
  const { options } = fixture(t)
  mkdirSync(options.outDir)
  const manifest = join(options.outDir, "package.json")
  for (const content of ['{"bloodJs":{"binary":"other.node"}}', "{"]) {
    writeFileSync(manifest, content)
    assert.throws(() => build(options), { name: "BuildError", code: "ERR_BLOOD_OUTPUT" })
    assert.equal(readFileSync(manifest, "utf8"), content)
    assert.deepEqual(readdirSync(options.outDir), ["package.json"])
  }
})

test("a compiler failure preserves the last build and the next build can replace it", (t) => {
  const { root, options, setAnswer } = fixture(t)
  const { binary, outDir } = build(options)
  const loaded = createRequire(import.meta.url)(binary)
  function snapshot() {
    return Object.fromEntries(
      readdirSync(outDir).map((file) => [file, readFileSync(join(outDir, file))]),
    )
  }
  function freshAnswer() {
    return execFileSync(process.execPath, ["-p", "require(process.argv[1]).answer()", binary], {
      encoding: "utf8",
    }).trim()
  }
  const before = snapshot()
  assert.equal(loaded.answer(), 42)
  setAnswer("unknown_value")
  assert.throws(() => build(options), { code: "ERR_BLOOD_BUILD", message: /unknown_value/ })
  assert.deepEqual(snapshot(), before)
  assert.equal(freshAnswer(), "42")
  setAnswer(17)
  assert.equal(build(options).binary, binary)
  assert.equal(freshAnswer(), "17")
  assert.equal(loaded.answer(), 42)
  assert.deepEqual(readdirSync(root).sort(), ["dist", "math.blood"])
})

test("generated names cannot hide the namespace or an exported function", (t) => {
  const { options } = fixture(t)
  writeFileSync(
    options.entry,
    `namespace context
pub fn blood_js_call_0(name: str) -> str { name.clone() }
pub fn context(x: Option<u64>) -> Option<u64> { x }
`,
  )
  const addon = createRequire(import.meta.url)(build(options).binary)
  assert.equal(addon.blood_js_call_0("world"), "world")
  assert.equal(addon.context(42n), 42n)
  assert.equal(addon.context(null), null)
})
