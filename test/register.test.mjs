import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-hook-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const tmp = join(dir, "tmp")
  mkdirSync(tmp)
  mkdirSync(join(dir, "test ł"))
  return {
    write(file, text) {
      writeFileSync(join(dir, file), text)
    },
    run(entry = "app.mjs") {
      const output = execFileSync(
        process.execPath,
        ["--import", "@farming-labs/blood-js/register", join(dir, entry)],
        {
          cwd: new URL("../", import.meta.url),
          env: { ...process.env, TMPDIR: tmp },
          encoding: "utf8",
        },
      )
      assert.deepEqual(
        readdirSync(tmp).filter((name) => name.startsWith("blood-js-")),
        [],
      )
      return output.trim()
    },
  }
}

test("a CommonJS entry can require Blood before importing it", (t) => {
  const { write, run } = fixture(t)
  write("math.blood", "namespace math\npub fn add(a: i32, b: i32) -> i32 { a + b }")
  write(
    "app.cjs",
    `
    const assert = require("node:assert/strict")
    const { add } = require("./math.blood")
    import("./math.blood").then((mod) => {
      assert.equal(mod.add, add)
      console.log(add(20, 22))
    })
  `,
  )
  assert.equal(run("app.cjs"), "42")
})

test("the hook removes build files before the first native call", (t) => {
  const { write, run } = fixture(t)
  write("math.blood", "namespace math\npub fn answer() -> i32 { 42 }")
  write(
    "app.mjs",
    `
    import { readdirSync } from "node:fs"
    import { tmpdir } from "node:os"
    import assert from "node:assert/strict"
    import { answer } from "./math.blood"
    assert.deepEqual(readdirSync(tmpdir()).filter(name => name.startsWith("blood-js-")), [])
    console.log(answer())
  `,
  )
  assert.equal(run(), "42")
})

test("Node imports and requires the same native function and sees edits on restart", (t) => {
  const { write, run } = fixture(t)
  write("ordinary.mjs", "export const n = 40")
  write(
    "app.mjs",
    `
    import { createRequire } from "node:module"
    import assert from "node:assert/strict"
    import { n } from "./ordinary.mjs?example=.blood"
    import { add } from "./test ł/math.blood"
    const require = createRequire(import.meta.url)
    assert.equal(add, require("./test ł/math.blood").add)
    assert.equal(add, (await import("./test ł/math.blood")).add)
    assert.ok(Object.values(require.cache).some(m => m.filename.endsWith(".node") && m.exports.add === add))
    console.log(add(n, 2))
  `,
  )
  write("test ł/math.blood", "namespace math\npub fn add(a: i32, b: i32) -> i32 { a + b }")
  assert.equal(run(), "42")
  write("test ł/math.blood", "namespace math\npub fn add(a: i32, b: i32) -> i32 { a - b }")
  assert.equal(run(), "38")
})

test("a failed build can be retried and the hook can be removed", (t) => {
  const { write, run } = fixture(t)
  write("math.blood", "namespace math\npub fn bad<T>(x: T) -> T { x }")
  write("second.blood", "namespace second\npub fn answer() -> i32 { 42 }")
  write(
    "app.mjs",
    `
    import { createRequire } from "node:module"
    import { writeFileSync } from "node:fs"
    import assert from "node:assert/strict"
    const require = createRequire(import.meta.url)
    assert.throws(() => require("./math.blood"), /generic/i)
    writeFileSync(new URL("./math.blood", import.meta.url), "namespace math\\npub fn answer() -> i32 { 42 }")
    console.log(require("./math.blood").answer())
    const { unregister } = await import(${JSON.stringify(import.meta.resolve("@farming-labs/blood-js/register"))})
    unregister()
    await assert.rejects(import("./second.blood"), { code: "ERR_UNKNOWN_FILE_EXTENSION" })
  `,
  )
  assert.equal(run(), "42")
})
