import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, collectArtifacts, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-enums-"))
const require = createRequire(import.meta.url)
const entry = join(dir, "stages.blood")
const source = readFileSync(new URL("../examples/enums.blood", import.meta.url), "utf8")
let native, web, output
before(async () => {
  writeFileSync(
    entry,
    source +
      `
/// @js enum
pub enum Mode { Quiet, Loud }

pub enum PrivateChoice { Yes, No }
pub fn unchanged(value:PrivateChoice)->PrivateChoice { value }
pub struct Job { pub state: Status, pub level: Priority }
pub fn jobs(input:Vec<Job>)->Vec<Job> { input.clone() }
pub fn echo(p:Priority)->Priority { p }
`,
  )
  output = build({ entry, outDir: join(dir, "native"), async: ["echo"], release: true })
  native = require(output.binary)
  const w = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
})
after(() => rmSync(dir, { recursive: true, force: true }))

for (const target of ["native", "web"]) {
  test(
    target + " exports frozen string and numeric choices without changing unmarked enums",
    async () => {
      const api = target === "native" ? native : web
      const { Status, Priority, Mode } = api
      assert.deepEqual(Status, { Waiting: "Waiting", Ready: "Ready", Done: "Done" })
      assert.deepEqual(Priority, { Low: 0, Normal: 1, High: 2 })
      assert.equal(Mode.Quiet, "Quiet")
      for (const object of [Status, Priority, Mode]) {
        assert.ok(Object.isFrozen(object))
        assert.throws(() => {
          object.extra = 1
        }, TypeError)
      }
      assert.equal(api.PrivateChoice, undefined)
      assert.equal(api.unchanged("Yes"), "Yes")
      assert.equal(api.advance(Status.Waiting), Status.Ready)
      assert.equal(api.high(Priority.Low), false)
      assert.equal(api.high(Priority.High), true)
      assert.equal(await api.echo(Priority.Normal), Priority.Normal)
      for (const bad of ["High", undefined, null, 2n])
        assert.throws(() => api.high(bad), { code: "ERR_INVALID_ARG_TYPE" })
      for (const bad of [-1, 3, 1.25, NaN, Infinity, 2 ** 32])
        assert.throws(() => api.high(bad), { code: "ERR_OUT_OF_RANGE" })
      assert.throws(() => api.advance(0), { code: "ERR_INVALID_ARG_TYPE" })
      const jobs = [{ state: Status.Done, level: Priority.High }]
      assert.deepEqual(api.jobs(jobs), jobs)
      assert.throws(() => api.jobs([{ state: "Waiting", level: 3 }]), { code: "ERR_OUT_OF_RANGE" })
    },
  )
}
test("source imports and collected addons expose the same enum values", async () => {
  assert.equal(require(output.cjs).Status, native.Status)
  assert.equal((await import(pathToFileURL(output.esm))).Priority, native.Priority)
  const combined = collectArtifacts({ inputs: [output.outDir], outDir: join(dir, "combined") })
  const api = require(combined.cjs)
  assert.equal(api.advance(api.Status.Waiting), api.Status.Ready)
  assert.equal(api.high(api.Priority.High), true)
  assert.deepEqual(combined.exports, output.exports)
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
   import assert from "node:assert/strict"
   import {Priority,high} from ${JSON.stringify(pathToFileURL(entry).href)}
   assert.equal(high(Priority.High),true)
 `,
  ])
})
test("collect rejects an invalid ordinal in a native manifest", () => {
  const input = join(dir, "tampered")
  cpSync(output.outDir, input, { recursive: true })
  const path = join(input, "package.json")
  const manifest = JSON.parse(readFileSync(path, "utf8"))
  manifest.bloodJs.enums.Priority.High = 8
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n")
  assert.throws(() => collectArtifacts({ inputs: [input], outDir: join(dir, "invalid") }), {
    code: "ERR_BLOOD_ARTIFACT",
    message: /Invalid enum exports/,
  })
})

test("declarations expose literal members and reject unknown choices", () => {
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Status,Priority,Mode,high,advance,echo } from "./native/index.js"
import {instantiate} from "./web/index.js"
const a: Status=advance(Status.Waiting)
const b: 2=Priority.High
const c: "Quiet"=Mode.Quiet
const d: Promise<Priority>=echo(Priority.Low)
const web=await instantiate(new Uint8Array())
const value: boolean=web.high(web.Priority.High)
// @ts-expect-error The runtime object is read-only.
Status.Ready="Ready"
// @ts-expect-error Only known numeric choices are valid.
high(3)
// @ts-expect-error A number cannot stand in for a string enum.
web.advance(web.Priority.Normal)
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
  assert.match(generateTypes({ entry }), /const Status/)
})
test("invalid enum declarations fail at the declaration", () => {
  assert.throws(
    () => parseModule("namespace flags\n/// @js enum\npub enum Mode { A, B }"),
    /pub fn/,
  )
  for (const bad of [
    "enum Bad { Data(i32) }",
    "struct Bad { pub id:i32 }",
    "enum then { A }",
    "enum Status { A }",
    "enum high { A }",
  ]) {
    assert.throws(() => parseModule(source + "\n/// @js enum\npub " + bad), SyntaxError)
  }
  assert.throws(() => parseModule(source.replace("enum number", "enum unknown")), SyntaxError)
})
