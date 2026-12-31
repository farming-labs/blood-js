import assert from "node:assert/strict"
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
`,
  )
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const w = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
})
after(() => rmSync(dir, { recursive: true, force: true }))

for (const target of ["native", "web"]) {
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
