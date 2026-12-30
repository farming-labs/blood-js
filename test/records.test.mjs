import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "blood-js"

const root = mkdtempSync(join(tmpdir(), "blood-js-records-"))
const entry = join(root, "records.blood")
const fixture = fileURLToPath(new URL("../examples/records.blood", import.meta.url))
const require = createRequire(import.meta.url)
const reading = () => ({
  station: "Adama",
  unit: "Celsius",
  values: new Float64Array([0.1, 0.2, 0.3]),
  note: null,
})
let native, web

before(async () => {
  writeFileSync(
    entry,
    readFileSync(fixture, "utf8") +
      `
pub struct Report { pub entry: Reading, pub active: bool }
pub fn report(data: Report) -> Report { data.clone() }
pub fn swap(pair: (i32, str)) -> (str, i32) { (pair.1.clone(), pair.0) }
pub fn verified(data: Reading, ok: bool) -> Result<Reading,str> {
    if ok { .Ok(data.clone()) } else { .Err("Invalid reading") }
}
`,
  )
  native = require(
    build({ entry, outDir: join(root, "node"), async: ["echo", "verified"], release: true }).binary,
  )
  const w = buildWasm({ entry, outDir: join(root, "web"), release: true })
  web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
})
after(() => rmSync(root, { recursive: true, force: true }))

for (const target of ["native", "web"]) {
  const get = () => (target === "native" ? native : web)
  test(target + " reconstructs records, enums, nested copies and exact tuples", async () => {
    const m = get()
    const input = reading()
    assert.deepEqual(m.describe(input), ["Adama", 3n])
    assert.equal(m.next_unit("Fahrenheit"), "Celsius")
    assert.deepEqual(m.swap([42, "Café"]), ["Café", 42])
    const pending = m.echo(input)
    input.values.fill(0)
    input.station = "mutated"
    assert.deepEqual(await pending, reading())
    const nested = { entry: { ...reading(), note: "" }, active: true }
    assert.deepEqual(m.report(nested), nested)
    assert.notEqual(m.report(nested).entry.values, nested.entry.values)
    if (target === "native")
      await assert.rejects(m.verified(input, false), { code: "ERR_BLOOD_RESULT" })
    else assert.throws(() => m.verified(input, false), { code: "ERR_BLOOD_RESULT" })
    assert.deepEqual(await m.verified(input, true), input)
  })
  test(
    target + " rejects missing, inherited and invalid members without hiding a getter error",
    async () => {
      const m = get()
      for (const input of [
        null,
        undefined,
        [],
        false,
        Object.create(reading()),
        { ...reading(), values: new Float32Array(1) },
      ]) {
        assert.throws(() => m.describe(input), { code: "ERR_INVALID_ARG_TYPE" })
      }
      assert.throws(() => m.describe({ ...reading(), note: undefined }), /reading.note/)
      assert.throws(() => m.next_unit("celsius"), { code: "ERR_OUT_OF_RANGE" })
      assert.throws(() => m.next_unit("Celsius\0"), { code: "ERR_OUT_OF_RANGE" })
      const sparse = []
      sparse[1] = "x"
      for (const bad of [null, {}, sparse, [1, "a", 2]])
        assert.throws(() => m.swap(bad), { code: "ERR_INVALID_ARG_TYPE" })
      const error = new Error("Getter")
      const input = {
        ...reading(),
        get note() {
          throw error
        },
      }
      assert.throws(
        () => m.describe(input),
        (e) => e === error,
      )
      if (target === "native") await assert.rejects(m.echo(input), (e) => e === error)
      assert.deepEqual(m.describe(reading()), ["Adama", 3n])
    },
  )
}

test("record types, enum variants and tuples are checked in all entry points", () => {
  writeFileSync(
    join(root, "consumer.mts"),
    `
import {echo,swap, type Reading} from "./node/index.js"
import {instantiate} from "./web/index.js"
const point: Reading={ station:"A", unit:"Celsius", values:new Float64Array(2), note:null }
const result: Promise<Reading>=echo(point)
const pair:[string,number]=swap([1,"x"])
const web=await instantiate(new Uint8Array())
const copy:Reading=web.echo(point)
// @ts-expect-error Use a declared enum variant.
echo({...point,unit:"unknown"})
// @ts-expect-error Use the matching typed view.
echo({...point,values:new Int32Array(1)})
// @ts-expect-error Tuple elements retain their order.
web.swap(["wrong",1])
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
    { cwd: root },
  )
  assert.match(generateTypes({ entry }), /export interface Reading/)
})
