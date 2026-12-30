import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc")

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "blood-js-types-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const entry = join(cwd, "math.blood")
  const types = join(cwd, "math.d.blood.ts")
  writeFileSync(entry, "namespace math\npub fn add(a: i32, b: i32) -> i32 { a + b }")
  const run = (...args) =>
    spawnSync(process.execPath, [cli, "types", entry, ...args], { cwd, encoding: "utf8" })
  return { cwd, entry, types, run }
}

test("strict TypeScript can import a .blood source with generated declarations", (t) => {
  const { cwd, types, run } = fixture(t)
  function check(async) {
    writeFileSync(
      join(cwd, "app.mts"),
      `
import {add} from "./math.blood"
const result: ${async ? "Promise<number>" : "number"} = add(20,22)
// @ts-expect-error Blood i32 arguments must be numbers.
add("20",22)
`,
    )
    execFileSync(
      process.execPath,
      [
        tsc,
        "--allowArbitraryExtensions",
        "--noEmit",
        "--strict",
        "--module",
        "nodenext",
        "--target",
        "es2022",
        "app.mts",
      ],
      { cwd },
    )
  }
  const sync = run()
  assert.equal(sync.status, 0, sync.stderr)
  assert.ok(sync.stdout.includes(types))
  check(false)
  assert.equal(run("--async", "add").status, 0)
  check(true)
  const working = readFileSync(types, "utf8")
  assert.equal(run("--async", "absent").status, 1)
  assert.equal(readFileSync(types, "utf8"), working)
  for (const flag of ["--wasm", "--release", "--out-dir=build"]) assert.equal(run(flag).status, 2)
})

test("type generation preserves hand-written declarations and symlinks", (t) => {
  const { cwd, types, run } = fixture(t)
  writeFileSync(types, "export const answer = 42")
  assert.equal(run().status, 1)
  assert.equal(readFileSync(types, "utf8"), "export const answer = 42")
  rmSync(types)
  assert.equal(run().status, 0)
  const generated = readFileSync(types, "utf8")
  const other = join(cwd, "other.ts")
  writeFileSync(other, generated)
  rmSync(types)
  symlinkSync(other, types)
  assert.equal(run("--async", "add").status, 1)
  assert.equal(readFileSync(other, "utf8"), generated)
})
