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

/// @js enum number
@derive(Copy, Show, std.Eq, std.Hash)
pub enum Code {
  /// @js value=-1
  Unknown,
  None,
  /// Can write.
  /// @js value=0x1F
  Writer,
  /// @js value=9007199254740991
  Last,
  /// @js value=-9007199254740991
  First,
  Second,
}
/// @js union
pub enum Input { Text(str), Number(Code), Nothing }
pub enum Event { Idle, Closed { code: Code, others: Set<Code> } }
@derive(Show)
/// @js error
pub enum Failure { Exit(Code) }
/// @js const
pub const BEST: Code = .Last
pub fn codes(values: Vec<Option<Code>>) -> Vec<Option<Code>> { values.clone() }
pub fn code(value: Code = .Writer) -> Code { value }
pub fn maybe(value: Option<Code>) -> Option<Code> { value }
pub fn input(value: Input) -> Input { value.clone() }
pub fn event(value: Event) -> Event { value.clone() }
pub fn exit(code: Code) -> bool fails { Failure } { fail .Exit(code) }
pub fn is_last(value: Code) -> bool { value is .Last }
/// @js iterator
pub fn Codes.next(mut codes: Codes) -> Option<Code> {
  codes.left -= 1
  if codes.left == 1 { .Some(.First) } else if codes.left == 0 { .Some(.Unknown) } else { .None }
}
/// @js class
pub struct Codes { priv left: i32 }
pub fn Codes.new() -> Codes { Codes { left: 2 } }
`,
  )
  output = build({ entry, outDir: join(dir, "native"), async: ["echo", "code"], release: true })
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
for (const target of ["native", "web"])
  test(target + " numeric variants use their own numbers", async () => {
    const api = target === "native" ? native : web
    const { Code, Codes, HttpStatus, Status } = api
    assert.deepEqual(HttpStatus, { Ok: 200, Created: 201, Accepted: 202, NotFound: 404 })
    assert.equal(api.httpStatus(Status.Done), 200)
    assert.equal(api.httpStatus(Status.Ready), HttpStatus.Accepted)
    const max = Number.MAX_SAFE_INTEGER
    const expected = { Unknown: -1, None: 0, Writer: 31, Last: max, First: -max, Second: 1 - max }
    assert.deepEqual(Code, expected)
    assert.ok(Object.isFrozen(Code))
    assert.equal(api.BEST, max)
    const all = Object.values(Code)
    for (const value of all) {
      assert.equal(await api.code(value), value)
      assert.equal(api.maybe(value), value)
      assert.equal(api.input(value), value)
      assert.equal(api.is_last(value), value === max)
      assert.throws(() => api.exit(value), { code: "Exit", value })
      const closed = { tag: "Closed", value: { code: value, others: new Set(all) } }
      assert.deepEqual(api.event(closed), closed)
    }
    assert.equal(await api.code(), 31)
    assert.equal(api.maybe(null), null)
    assert.equal(api.input("31"), "31")
    assert.equal(api.input(null), null)
    assert.deepEqual(api.codes([...all, null]), [...all, null])
    assert.deepEqual([...new Codes()], [Code.First, Code.Unknown])
    for (const bad of [1, 30, 32, 0.5, -1.5, 2 - max, 2 ** 53, NaN, Infinity])
      for (const [call, path] of [
        [() => api.is_last(bad), "value"],
        [() => api.codes([0, bad]), "values.1"],
        [() => api.input(bad), "value"],
      ])
        assert.throws(call, {
          name: "RangeError",
          code: "ERR_OUT_OF_RANGE",
          message: `Pass a declared enum variant for argument \`${path}\`.`,
        })
    for (const bad of ["31", "Writer", undefined, null, 31n, true, {}])
      assert.throws(() => api.is_last(bad), {
        name: "TypeError",
        code: "ERR_INVALID_ARG_TYPE",
        message: "Pass a number for argument `value`.",
      })
  })

test("source imports and collected addons expose the same enum values", async () => {
  assert.equal(require(output.cjs).Status, native.Status)
  assert.equal((await import(pathToFileURL(output.esm))).Priority, native.Priority)
  const combined = collectArtifacts({ inputs: [output.outDir], outDir: join(dir, "combined") })
  const api = require(combined.cjs)
  assert.equal(api.advance(api.Status.Waiting), api.Status.Ready)
  assert.equal(api.high(api.Priority.High), true)
  assert.deepEqual(api.Code, native.Code)
  assert.equal(api.httpStatus(api.Status.Done), api.HttpStatus.Ok)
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
test("collect rejects a changed number in a native manifest", () => {
  const input = join(dir, "tampered")
  cpSync(output.outDir, input, { recursive: true })
  const path = join(input, "package.json")
  const manifest = readFileSync(path, "utf8")
  for (const [value, message] of [
    [0, /Invalid enum exports/],
    [0.5, /Invalid enum exports/],
    [2 ** 53, /Invalid enum exports/],
    ["High", /Invalid enum exports/],
    [null, /Invalid enum exports/],
    [8, /Unexpected content in index\.cjs/],
  ]) {
    const info = JSON.parse(manifest)
    info.bloodJs.enums.Priority.High = value
    writeFileSync(path, JSON.stringify(info, null, 2) + "\n")
    assert.throws(
      () => collectArtifacts({ inputs: [input], outDir: join(dir, "invalid") }),
      { code: "ERR_BLOOD_ARTIFACT", message },
      String(value),
    )
  }
})

test("declarations expose literal members and reject unknown choices", () => {
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { BEST,Code,Codes,HttpStatus,Status,Priority,Mode,code,high,httpStatus,input,advance,echo } from "./native/index.js"
import {instantiate} from "./web/index.js"
const a: Status=advance(Status.Waiting)
const b: 2=Priority.High
const c: "Quiet"=Mode.Quiet
const d: Promise<Priority>=echo(Priority.Low)
const web=await instantiate(new Uint8Array())
const value: boolean=web.high(web.Priority.High)
const best: 9007199254740991 | Code=BEST
const reply: 200 | 201 | 202 | 404=httpStatus(Status.Done)
if (reply === HttpStatus.NotFound) { const missing: 404=reply }
code(Code.Writer); code(31); code(); input(Code.First); input("text"); input(null)
const seen: Code[]=[...new Codes()]
// @ts-expect-error The number of a variant that does not exist.
code(30)
// @ts-expect-error A reply can have four values.
if (reply === 500) high(0)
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
test("an invalid number of a variant fails at its source line", () => {
  const parse = (body, marker = "enum number") =>
    parseModule(
      `namespace bad\n/// @js ${marker}\npub enum A {\n${body}\n}\npub fn f(a: A) {}`,
      "bad.blood",
    )
  const use = "Use `/// @js value=10` above 'X', with a whole number"
  for (const [body, line, message, marker] of [
    ["/// @js value=\nX", 4, use],
    ["/// @js\nX", 4, use],
    ["/// @js value=ten\nX", 4, use],
    ["/// @js value=1.5\nX", 4, use],
    ["/// @js value=1e3\nX", 4, use],
    ["/// @js value=010\nX", 4, use],
    ["/// @js value=-0\nX", 4, use],
    ["/// @js value=+1\nX", 4, use],
    ["/// @js value=1_000\nX", 4, use],
    ["/// @js value=9007199254740992\nX", 4, use],
    ["/// @js value=-9007199254740992\nX", 4, use],
    ["/// @js value=1 value=2\nX", 4, use],
    ["/// @js value=1\n/// @js value=2\nX", 4, use],
    ["/// @js name=x\nX", 4, use],
    ["/// @js value=9007199254740991\nW,\nX", 6, use],
    ["W,\n/// @js value=0\nX", 5, "Choose another number for 'X'. This enum already has 0."],
    [
      "/// @js value=1\nV,\n/// @js value=0\nW,\n/// Docs.\nX",
      9,
      "Choose another number for 'X'. This enum already has 1.",
    ],
    ["/// @js value=1\nX", 4, "Put `/// @js enum number` above the enum", "enum"],
    ["/// @js value=1\nX(i32)", 4, "Put `/// @js enum number` above the enum", "name=B"],
  ])
    assert.throws(
      () => parse(body, marker),
      ({ message: text }) => {
        assert.match(text, new RegExp(`^bad\\.blood:${line}:\\d+: `), body)
        assert(text.includes(message), `${body}\n${text}`)
        return true
      },
    )
  const numbers = (body) => parse(body).enums[0].numbers
  assert.deepEqual(numbers("X, Y, Z"), [0, 1, 2])
  assert.deepEqual(numbers("X,\n/// @js value=5\nY, Z"), [0, 5, 6])
  assert.deepEqual(numbers("/// @js value=-2\nX, Y, Z, W"), [-2, -1, 0, 1])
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
