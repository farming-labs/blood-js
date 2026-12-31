import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { Worker } from "node:worker_threads"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-constructors-"))
const require = createRequire(import.meta.url)
const source = readFileSync(new URL("../examples/constructors.blood", import.meta.url), "utf8")
const entry = join(dir, "construction.blood")
let native, web, output
before(async () => {
  writeFileSync(
    entry,
    source +
      `
@derive(Show)
pub enum Fault { Empty }

/// @js external
pub struct Label { priv text: str }

pub fn Label.new(text: str) -> Label fails { Fault } {
    if text.len() == 0 { fail .Empty }
    Label { text: text.clone() }
}
pub fn Label.read(label: Label) -> str { label.text.clone() }
/// @js name=copy
pub fn Label.duplicate(label: Label) -> Label { Label { text:label.text.clone() } }
pub fn Label.fixed() -> Label { Label { text:"fixed" } }
`,
  )
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const w = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
})
after(() => rmSync(dir, { recursive: true, force: true }))

for (const target of ["native", "web"]) {
  test(target + " creates independent instances without replaying the constructor", () => {
    const { Score, Label } = target === "native" ? native : web
    const detached = Score.fromPair
    assert.throws(() => detached(0, -1), { code: "ERR_BLOOD_RESULT" })
    const first = detached(20, 22)
    assert.ok(first instanceof Score)
    assert.equal(first.value, 42)
    const second = first.plus(-45)
    assert.equal(second.value, -3)
    assert.ok(second instanceof Score)
    assert.throws(() => new Score(-3), { code: "ERR_BLOOD_RESULT" })
    first.dispose()
    assert.equal(second.value, -3)
    assert.throws(() => first.plus(1), { code: "ERR_BLOOD_DISPOSED" })
    second.dispose()
    second.dispose()
    const label = Label.fixed()
    const copy = Label.copy(label)
    Label.dispose(label)
    assert.equal(Label.read(copy), "fixed")
    Label.dispose(copy)
  })
  test(
    target + " recovers from declared constructor errors without disturbing live instances",
    () => {
      const { Score, Label } = target === "native" ? native : web
      const first = new Score(20)
      const label = Label("kept")
      for (let i = 0; i < 32; i++) {
        assert.throws(() => new Score(-1), {
          code: "ERR_BLOOD_RESULT",
          message: "Points cannot be negative.",
        })
        assert.throws(() => Label(""), { code: "ERR_BLOOD_RESULT", message: /Empty/ })
      }
      const next = new Score(22)
      const retry = Label("retry")
      assert.equal(first.value + next.value, 42)
      assert.equal(Label.read(label), "kept")
      assert.equal(Label.read(retry), "retry")
      Label.dispose(label)
      Label.dispose(retry)
      first.dispose()
      next.dispose()
      assert.throws(() => next.value, { code: "ERR_BLOOD_DISPOSED" })
    },
  )
}
test("constructors must return their owner and use one supported error channel", () => {
  const invalid = join(dir, "invalid.blood")
  for (const type of [
    "Result<i32, str>",
    "Result<Score, i32>",
    "Result<Score, str> fails { Fault }",
    "Option<Score>",
  ]) {
    writeFileSync(invalid, source.replace("Result<Score, str>", type))
    assert.throws(() => generateTypes({ entry: invalid }), SyntaxError)
  }
})

test("a class factory is local to each Node environment and keeps the original constructor", async () => {
  for (const lib of [require(output.cjs), await import(pathToFileURL(output.esm))]) {
    assert.equal(lib.Score, native.Score)
  }
  const worker = new Worker(
    `
    const { Score } = require(require("node:worker_threads").workerData)
    const { fromPair } = Score
    for(let i=0;i<256;i++) {
      const score = fromPair(20, i)
      require("node:assert/strict").equal(score.value,20+i)
      if(i%2) score.dispose()
    }
  `,
    { eval: true, workerData: output.binary },
  )
  assert.deepEqual(await once(worker, "exit"), [0])
  const local = native.Score.fromPair.call(
    function Wrong() {
      throw new Error("wrong receiver")
    },
    2,
    40,
  )
  assert.equal(local.value, 42)
  local.dispose()
})

test("direct source imports construct instances through the generated factory", () => {
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
    import assert from "node:assert/strict"
    import { Score } from ${JSON.stringify(pathToFileURL(entry).href)}
    const pair = Score.fromPair(20,22)
    assert.equal(pair.value,42)
    assert.ok(pair instanceof Score)
    pair.dispose()
  `,
  ])
})

test("factory declarations expose the instance type instead of a handle", () => {
  writeFileSync(
    join(dir, "factory.mts"),
    `
import { Score, Label } from "./native/index.js"
import { instantiate } from "./web/index.js"
using value: Score = Score.fromPair(20,22)
using another: Score = value.plus(0)
const label: Label = Label.copy(Label.fixed())
// @ts-expect-error The bridge keeps the numeric handle private.
const handle: bigint = value.plus(0)
const web = await instantiate(new Uint8Array())
using remote = web.Score.fromPair(20,22).plus(0)
const points: number = remote.value
web.Label.read(web.Label.copy(web.Label.fixed()))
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
      "factory.mts",
    ],
    { cwd: dir },
  )
})
