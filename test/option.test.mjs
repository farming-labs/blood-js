import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"

import { build } from "@farming-labs/blood-js"

const require = createRequire(import.meta.url)
const cases = [
  ["i32", 0, -(2 ** 31)],
  ["u32", 0, 2 ** 32 - 1],
  ["i64", 0n, -(2n ** 63n)],
  ["u64", 0n, 2n ** 64n - 1n],
  ["f32", 0, 0.25],
  ["f64", 0, Number.MAX_VALUE],
  ["bool", false, true],
]
let dir, addon

before(() => {
  dir = mkdtempSync(join(tmpdir(), "blood-js-option-"))
  const entry = join(dir, "option.blood")
  const echoes = cases.map(([t]) => `pub fn echo_${t}(x: Option<${t}>) -> Option<${t}> { x }`)
  writeFileSync(
    entry,
    `namespace optional
${echoes.join("\n")}
pub fn absent() -> Option<i32> { .None }
pub fn or_zero(x: Option<i32>) -> i32 { x ?? 0 }
pub fn display(x: Option<i32>, fallback: str) -> str {
    if x is .Some(value) { return "\${value}" }
    fallback.clone()
}
pub fn first(x: Option<u64>, y: Option<u64>) -> Option<u64> {
    if x is .Some(value) { return .Some(value) }
    y
}
`,
  )
  const result = build({ entry, outDir: join(dir, "dist"), release: true, async: ["first"] })
  addon = require(result.binary)
})

after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test("None survives a round trip separately from zero and false", () => {
  assert.equal(addon.absent(), null)
  assert.equal(addon.or_zero(null), 0)
  assert.equal(addon.or_zero(-3), -3)
  assert.equal(addon.display(null, "missing"), "missing")
  assert.equal(addon.display(0, "missing"), "0")
  for (const [type, zero, value] of cases) {
    const echo = addon[`echo_${type}`]
    for (const x of [null, zero, value]) assert.equal(echo(x), x)
    assert.throws(() => echo(undefined), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => echo(), { code: "ERR_INVALID_ARG_COUNT" })
  }
  assert.throws(() => addon.echo_u32(-1), { code: "ERR_OUT_OF_RANGE" })
})

test("queued optional arguments and results belong to each call", async () => {
  const inputs = [
    [null, null],
    [0n, 42n],
    [null, 2n ** 64n - 1n],
    [5n, null],
  ]
  const results = await Promise.all(inputs.map(([x, y]) => addon.first(x, y)))
  assert.deepEqual(results, [null, 0n, 2n ** 64n - 1n, 5n])
  await assert.rejects(addon.first(null, undefined), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(addon.first(1n, -1n), { code: "ERR_OUT_OF_RANGE" })
})

test("strict declarations require a value or explicit null", () => {
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { echo_bool, first, or_zero } from "./dist/index.js"
const flag: boolean | null = echo_bool(false)
const zero: number = or_zero(null)
const result: Promise<bigint | null> = first(0n, null)
// @ts-expect-error A nullable result needs narrowing.
const definite: boolean = echo_bool(null)
// @ts-expect-error An explicit null is required.
echo_bool(undefined)
// @ts-expect-error Omission is not allowed.
or_zero()
// @ts-expect-error The underlying type must still be bigint.
first(null, 0)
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
