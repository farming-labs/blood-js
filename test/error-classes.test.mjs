import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { build, buildWasm } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-error-classes-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
// The class, the code and the data of each failure.
const failures = [
  [TypeError, "EMPTY"],
  [RangeError, "tooLarge", 70000],
  [SyntaxError, "UNEXPECTED", { text: "80a", at: 2 }],
  [Error, "TAKEN", ["web", 80]],
]
const source =
  readFileSync(new URL("../examples/errors.blood", import.meta.url), "utf8") +
  `
/// Why a port is refused.
/// @js error=TypeError case=SCREAMING_SNAKE_CASE
pub enum PortError {
    /// The text is empty.
    Empty,
    /// @js error=RangeError name=tooLarge
    TooLarge(u32),
    /// @js error=SyntaxError
    Unexpected { text: str, at: u32 },
    /// @js error=Error
    Taken(str, u32),
}
impl Show for PortError { fn show(error: PortError, mut out: str) { out.push("No \\u{0} ወደብ") } }
/// @js error=RangeError
@derive(Show)
pub enum Limit { Reached }
/// @js error
@derive(Show)
pub enum Mixed {
    Plain,
    /// @js name=wrong-type
    /// @js error=TypeError
    Wrong,
}

pub fn refuse(kind: u32) -> () fails { PortError } {
    match kind {
        1 => fail .Empty,
        2 => fail .TooLarge(70000),
        3 => fail .Unexpected { text: "80a", at: 2 },
        4 => fail .Taken("web", 80),
        _ => (),
    }
}
priv fn check(kind: u32) -> Result<(), PortError> { try refuse(kind) }
pub fn scalar(kind: u32) -> u32 fails { PortError } { refuse(kind)?; kind }
pub fn result(kind: u32) -> Result<str, PortError> { check(kind)?; .Ok("fine") }
pub fn several(kind: u32) -> u32 fails { std.sys.IoError, PortError, Limit, Mixed } {
    refuse(kind)?
    if kind == 5 { fail Limit.Reached }
    if kind == 6 { fail Mixed.Plain }
    if kind == 7 { fail Mixed.Wrong }
    if kind == 8 { fail std.sys.io(.NotFound, "ports.txt") }
    kind
}
pub fn limit() -> Vec<f64> fails { Limit } { fail .Reached }

pub struct Port { priv number: u32 }
pub fn Port.new(kind: u32) -> Port fails { PortError } {
    refuse(kind)?
    Port { number: kind }
}
pub fn Port.change(mut port: Port, kind: u32) -> Result<u32, PortError> {
    check(kind)?
    port.number = kind
    .Ok(port.number)
}
/// @js iterator
pub fn Port.step(mut port: Port) -> Option<u32> fails { PortError } {
    port.number += 1
    refuse(port.number)?
    .Some(port.number)
}
`
const asynchronous = `
/// @js async
pub fn later(kind: u32) -> Vec<str> fails { PortError, Limit } {
    refuse(kind)?
    if kind == 5 { fail Limit.Reached }
    ["fine"]
}
/// @js await
pub fn visit(kind: u32, check: u32 -> u32) -> u32 fails { PortError } { refuse(check(kind))?; kind }
`

function thrown(call) {
  try {
    call()
  } catch (error) {
    return error
  }
  assert.fail("The call did not throw.")
}

function matches(error, [type, code, ...value], message = "No \u0000 ወደብ") {
  assert.equal(Object.getPrototypeOf(error), type.prototype)
  assert.equal(error.name, type.name)
  assert.equal(error.message, message)
  assert.match(error.stack, new RegExp(`^${type.name}: `))
  assert.deepEqual({ ...error }, { code, ...(value.length && { value: value[0] }) })
}

let native, web, output
before(async () => {
  const entry = join(dir, "ports.blood")
  writeFileSync(entry, source + asynchronous)
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source)
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  web = await instantiate(readFileSync(wasm.binary))
})

test("each variant throws the class that the source chooses", () => {
  for (const api of [native, web]) {
    failures.forEach((failure, i) => {
      for (const name of ["refuse", "scalar", "result", "several"])
        matches(
          thrown(() => api[name](i + 1)),
          failure,
        )
    })
    assert.equal(api.refuse(0), undefined)
    assert.equal(api.result(0), "fine")
    matches(thrown(api.limit), [RangeError, "Reached"], "Limit.Reached")

    // Every type of a clause keeps its own classes.
    matches(
      thrown(() => api.several(5)),
      [RangeError, "Reached"],
      "Limit.Reached",
    )
    matches(
      thrown(() => api.several(6)),
      [Error, "Plain"],
      "Mixed.Plain",
    )
    matches(
      thrown(() => api.several(7)),
      [TypeError, "wrong-type"],
      "Mixed.Wrong",
    )
    const missing = thrown(() => api.several(8))
    assert.equal(Object.getPrototypeOf(missing), Error.prototype)
    assert.equal(missing.code, "ENOENT")
    assert.equal(api.several(9), 9)

    assert.equal(api.quantity("7"), 7)
    for (const text of ["100", "99999999999"])
      matches(
        thrown(() => api.quantity(text)),
        [RangeError, "TooMany"],
        "Order at most 99 of one item.",
      )
    matches(
      thrown(() => api.quantity("ten")),
      [SyntaxError, "Malformed"],
      "Write the quantity in digits.",
    )
  }
})

test("constructors, methods and iterators throw the same classes", () => {
  for (const api of [native, web]) {
    failures.forEach((failure, i) => {
      matches(
        thrown(() => new api.Port(i + 1)),
        failure,
      )
      const port = new api.Port(9)
      matches(
        thrown(() => port.change(i + 1)),
        failure,
      )
      assert.equal(port.change(8), 8)
      port.change(0)
      if (i) assert.throws(() => port.next(), TypeError)
      else
        matches(
          thrown(() => [...port]),
          failure,
        )
      port.dispose()
    })
  }
})

test("workers and awaited callbacks reject with the same classes", async () => {
  const reject = (promise) =>
    promise.then(
      () => assert.fail("The call did not reject."),
      (error) => error,
    )
  const errors = await Promise.all(failures.map((_, i) => reject(native.later(i + 1))))
  errors.forEach((error, i) => matches(error, failures[i]))
  matches(await reject(native.later(5)), [RangeError, "Reached"], "Limit.Reached")
  assert.deepEqual(await native.later(0), ["fine"])
  matches(await reject(native.visit(1, async (n) => n + 2)), failures[2])
  assert.equal(await native.visit(0, (n) => n), 0)
})

test("each thread gets the classes of its own environment", async () => {
  const worker = new Worker(
    `
const { parentPort, workerData } = require("node:worker_threads")
const api = require(workerData)
const found = []
for (const kind of [1, 2, 3, 4])
  try { api.scalar(kind) } catch (error) {
    found.push([error.name, error.constructor === globalThis[error.name], error.code])
  }
parentPort.postMessage(found)
`,
    { eval: true, workerData: output.binary },
  )
  const [found] = await Promise.all([
    new Promise((resolve, reject) => worker.once("message", resolve).once("error", reject)),
    new Promise((resolve) => worker.once("exit", resolve)),
  ])
  assert.deepEqual(
    found,
    failures.map(([type, code]) => [type.name, true, code]),
  )
})

test("declarations name the class of each failure", () => {
  const types = readFileSync(output.types, "utf8")
  assert.match(
    types,
    /export type PortError = \(globalThis\.TypeError & \{ code: "EMPTY"; value\?: never \}\) \| \(globalThis\.RangeError & \{ code: "tooLarge"; value: number \}\) \| \(globalThis\.SyntaxError & \{ code: "UNEXPECTED"; value: \{ text: string; at: number \} \}\) \| \(globalThis\.Error & \{ code: "TAKEN"; value: \[string, number\] \}\)\n/,
  )
  assert.match(types, /export type Limit = globalThis\.RangeError & \(\{ code: "Reached"; /)
  assert.match(types, /export type OrderError = globalThis\.Error & \(\{ code: "Empty"; /)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { scalar, type Limit, type PortError } from "./native/index.js"
import type { PortError as WebError } from "./web/index.js"
function show(error: PortError | Limit): string {
  switch (error.code) {
    case "EMPTY": return error.message
    case "tooLarge": return error.value.toFixed()
    case "UNEXPECTED": return error.value.text + error.value.at.toFixed()
    case "TAKEN": return error.value[0] + error.value[1].toFixed()
    case "Reached": return (error satisfies RangeError).message
  }
}
try {
  scalar(1)
} catch (error) {
  if (error instanceof RangeError) show(error as PortError)
  const web: PortError = error as WebError
  // @ts-expect-error This code does not exist.
  if (web.code === "Empty") throw error
}
`,
  )
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      "--strict",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--noEmit",
      "--module",
      "nodenext",
      "--target",
      "esnext",
      "consumer.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})

test("a wrong class fails at its source line", () => {
  const classes =
    "Use `error=` once, with `Error`, `TypeError`, `RangeError` or `SyntaxError` as the class."
  const marker = "Put `/// @js error` above the enum to choose the JavaScript class of a variant."
  const wrong = "Use `@js error` or `@js error=TypeError` on a public enum that implements Show."
  for (const [declaration, line, message] of [
    ["/// @js error=URIError\npub enum Fault { A }", 2, classes],
    ["/// @js error=\npub enum Fault { A }", 2, classes],
    ["/// @js error=typeError\npub enum Fault { A }", 2, classes],
    ["/// @js error=TypeError error=TypeError\npub enum Fault { A }", 2, classes],
    ["/// @js error error=TypeError\npub enum Fault { A }", 3, wrong],
    ["/// @js error=TypeError\npub struct Fault { pub a: u32 }", 3, wrong],
    ["/// @js error=TypeError number\npub enum Fault { A }", 3, wrong],
    [
      "/// @js error=TypeError tag=type\npub enum Fault { A(u32) }",
      2,
      "Use `/// @js tag=type` once, on a public enum with data. Only `name=` and `case=` can stand beside it.",
    ],
    ["pub enum Fault {\n/// @js error=TypeError\nA }", 3, marker],
    ["pub enum Fault {\n/// @js name=a error=TypeError\nA }\npub fn g(a: Fault) { }", 3, marker],
    ["/// @js error\npub enum Fault {\n/// @js error=Type\nA }", 4, classes],
    [
      "/// @js error\npub enum Fault {\n/// @js error=TypeError\n/// @js error=Error\nA }",
      4,
      classes,
    ],
    [
      "/// @js error\npub enum Fault {\n/// @js error\nA }",
      4,
      "Use `/// @js name=publicName` above 'A', with letters, digits or any of `_ $ @ # : . / + -`.",
    ],
  ])
    assert.throws(
      () =>
        parseModule(
          `namespace bad\n${declaration}\npub fn f() -> u32 fails { Fault } { 1 }`,
          "bad.blood",
        ),
      (error) =>
        error.message.startsWith(`bad.blood:${line}:`) && error.message.endsWith(" " + message),
      declaration,
    )
})
