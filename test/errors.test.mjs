import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { constants, tmpdir } from "node:os"
import { join } from "node:path"
import test, { after, before } from "node:test"
import { pathToFileURL } from "node:url"
import { getSystemErrorName } from "node:util"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"
import { libraryErrors } from "../dist/types.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-errors-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/errors.blood", import.meta.url), "utf8") +
  `
/// @js opaque
pub struct JSValue { pub slot: u64 }
/// @js date
pub struct JSDate { pub milliseconds: i64 }
@derive(Copy, Show)
pub enum Unit { Pixel, Percent }
pub struct Span { pub from: u32, pub to: u32 = 9, pub note: Option<str> = .None }

/// @js error
pub enum Problem {
    Empty,
    Text(str),
    Pair(i64, bool),
    Inside { span: Span, unit: Unit, tags: Vec<str> },
    Bytes(Vec<u8>),
    Rows(Vec<Vec<str>>),
    Names(Map<str, u32>),
    Maybe(Option<u32>),
    When(JSDate),
    Given(JSValue),
    Named { code: str, message: str },
}
impl Show for Problem {
    fn show(problem: Problem, mut out: str) { out.push(r#"Refused "$x" \\n ሰላም"#) }
}
priv fn refuse(kind: u32, value: JSValue) -> () fails { Problem } {
    if kind == 1 { fail .Empty }
    if kind == 2 { fail .Text("a\\u{0}ሰላም") }
    if kind == 3 { fail .Pair(-9223372036854775808, true) }
    if kind == 4 { fail .Inside { span: Span { from: 3, to: 4 }, unit: .Percent, tags: ["a", ""] } }
    if kind == 5 { fail .Bytes([0, 255]) }
    if kind == 6 { fail .Rows([["a"], [], ["b", "c"]]) }
    if kind == 7 {
        let names = Map.new<str, u32>()
        names.insert("__proto__", 7)
        fail .Names(move names)
    }
    if kind == 8 { fail .Maybe(.None) }
    if kind == 9 { fail .Maybe(.Some(0)) }
    if kind == 10 { fail .When(JSDate { milliseconds: 1 }) }
    if kind == 11 { fail .When(JSDate { milliseconds: 9000000000000000 }) }
    if kind == 12 { fail .Given(JSValue { slot: value.slot }) }
    if kind == 13 { fail .Named { code: "mine", message: "other" } }
}

pub fn scalar(kind: u32, value: JSValue) -> bool fails { Problem } { refuse(kind, value)?; true }
pub fn unit(kind: u32, value: JSValue) -> Result<(), Problem> { try refuse(kind, value) }
pub fn text(kind: u32, value: JSValue) -> Result<str, Problem> { unit(kind, value)?; .Ok("fine") }
pub fn bytes(kind: u32, value: JSValue) -> Vec<u8> fails { Problem } { refuse(kind, value)?; [1, 2] }
pub fn optional(kind: u32, value: JSValue) -> Option<Vec<str>> fails { Problem } {
    refuse(kind, value)?
    .Some(["a"])
}
pub fn record(kind: u32, value: JSValue) -> Result<Span, Problem> {
    unit(kind, value)?
    .Ok(Span { from: 1 })
}
pub fn widen(span: Span) -> u32 { span.to - span.from }
/// @js types=i32 name=cloned
pub fn cloned<T: Clone>(kind: u32, value: JSValue, item: T) -> T fails { Problem } {
    refuse(kind, value)?
    item.clone()
}
/// @js external
pub fn external(kind: u32, value: JSValue) -> Vec<f64> fails { Problem } { refuse(kind, value)?; [0.5] }

pub struct Gate { priv opened: u32 }
pub fn Gate.new(kind: u32, value: JSValue) -> Result<Gate, Problem> {
    unit(kind, value)?
    .Ok(Gate { opened: 0 })
}
pub fn Gate.open(mut gate: Gate, kind: u32, value: JSValue) -> u32 fails { Problem } {
    gate.opened += 1
    refuse(kind, value)?
    gate.opened
}
pub fn Gate.find(kind: u32, value: JSValue) -> Option<Gate> fails { Problem } {
    refuse(kind, value)?
    .None
}
/// @js get name=state
pub fn Gate.state(gate: Gate) -> u32 fails { Problem } {
    if gate.opened > 2 { fail .Pair(2, false) }
    gate.opened
}
/// @js iterator
pub fn Gate.step(mut gate: Gate) -> Result<Option<u32>, Problem> {
    gate.opened += 1
    if gate.opened > 4 { return .Err(.Maybe(.Some(gate.opened))) }
    .Ok(.Some(gate.opened))
}

// Errors without the marker keep the general code.
@derive(Show)
pub enum Plain { Large { limit: u32 } }
pub struct Reason { pub text: str }
impl Show for Reason { fn show(reason: Reason, mut out: str) { out.push(reason.text) } }
pub fn plain(n: u32) -> Result<u32, Plain> { if n > 3 { .Err(.Large { limit: 3 }) } else { .Ok(n) } }
pub fn plainly(n: u32) -> u32 fails { Plain } { if n > 3 { fail .Large { limit: 3 } }; n }
pub fn reasoned(ok: bool) -> Result<bool, Reason> { if ok { .Ok(true) } else { .Err(Reason { text: "no" }) } }
// Blood's own errors keep it, too.
pub fn decoded(text: str) -> i64 fails { std.json.Bad } { std.json.decode<i64>(text)? }
pub fn added(a: u32, b: u32) -> u32 fails { std.Overflow, } { a.checked_add(b)? }
pub fn found(at: u64) -> Result<u64, Malformed> { if at > 3 { .Err(Malformed { at }) } else { .Ok(at) } }
// The errors of the system get the codes of Node.
pub fn read(kind: u32) -> Result<u32, std.sys.IoError> {
    let kinds: Vec<std.sys.IoKind> = [
        .NotFound, .Denied, .NotPermitted, .Exists, .NotDir, .IsDir, .NotEmpty, .Invalid, .TimedOut,
        .WouldBlock, .BrokenPipe, .UnexpectedEof, .Other { code: std.os.ENOSPC }, .Other { code: 9999 },
    ]
    if kind.to_u64() == kinds.len() { return .Ok(kind) }
    .Err(std.sys.io(kinds[kind.to_u64()], "ሰላም.txt"))
}
pub fn resolve(kind: u32) -> u32 fails { std.sys.DnsError } {
    let host = "a.example"
    match kind {
        0 => fail .NotFound { host },
        1 => fail .InvalidHost { host },
        2 => fail .TemporaryFailure { host },
        3 => fail .ServerFailure { host },
        4 => fail .OutOfMemory { host },
        5 => fail .Platform { host, code: 7 },
        _ => kind,
    }
}
pub fn listen(kind: u32) -> u32 fails { std.os.Errno } {
    let codes = [std.os.EADDRINUSE, std.os.ECONNREFUSED, 9999]
    if kind == 3 { return kind }
    fail std.os.Errno { code: codes[kind.to_u64()] }
}
// A function can fail with several types, and one of them can hide its fields.
/// @js error
@derive(Show)
pub enum Other { Empty, Long { max: u32, r#type: str }, Two(i64, Vec<str>) }
@derive(Show)
pub struct Hidden { priv secret: u32, pub shown: u32 }
@derive(Show)
pub struct Open {
    @std.Json(rename: "a (b") pub text: str,
    pub rows: Vec<Map<str, (u32, bool)>> = [],
    pub last: u32,
}
@derive(Show)
pub enum Mixed {
    One,
    @std.Json(rename: "2", alias: "two")
    Two(Vec<str>, Option<u32>),
    Three { @std.Json(omit_empty) r#match: u32, b: str = "b" },
}
pub fn pick(kind: u32, text: str = "fine") -> str
fails { Other, Hidden, Open, Mixed, std.sys.IoError, std.Overflow, Malformed, std.DivByZero, } {
    match kind {
        0 => fail Other.Empty,
        1 => fail Other.Long { max: 3, r#type: "long" },
        2 => fail Other.Two(-7, ["a", "b"]),
        3 => fail Hidden { secret: 42, shown: 1 },
        4 => fail Open { text: "open", last: 9 },
        5 => fail Mixed.One,
        6 => fail Mixed.Two(["x"], .Some(1)),
        7 => fail Mixed.Three { r#match: 2 },
        8 => fail std.sys.io(.NotFound, "a.txt"),
        9 => fail std.Overflow {},
        10 => fail Malformed { at: 5 },
        11 => fail std.DivByZero {},
        _ => text.clone(),
    }
}
pub fn divide(a: i32, b: i32) -> i32 fails { std.DivByZero, std.Overflow } { a.checked_div(b)? }
pub fn texted(ok: bool) -> Result<bool, str> { if ok { .Ok(true) } else { .Err(r#""$x" \${y} $$ ሰላም"#) } }

/// @js await
pub fn visit(kind: u32, f: u32 -> u32) -> u32 fails { Problem } {
    let seen = f(kind)
    if seen == 1 { fail .Empty }
    if seen == 2 { fail .Rows([["later"]]) }
    seen
}
pub fn failed(code: i32) -> u32 fails { std.sys.IoError } { fail std.sys.io_of(code, "a") }
/// @js async
pub fn later(kind: u32, value: JSValue) -> Result<Vec<u8>, Problem> { unit(kind, value)?; .Ok([1]) }
/// @js async tasks
pub fn split(values: [f64]) -> Vec<f64> needs { std.tasks.Tasks } fails { Problem } {
    if values.len() == 0 { fail .Empty }
    if values.len() == 1 { fail .Named { code: "one", message: "two" } }
    std.tasks.par_map(values) { value => value * 2.0 }
}
`
const entry = join(dir, "errors.blood")
const given = { given: true }
const message = 'Refused "$x" \\n ሰላም'
const names = Object.defineProperty({}, "__proto__", { value: 7, enumerable: true })
const inside = {
  span: { from: 3, to: 4, note: null },
  unit: "Percent",
  tags: ["a", ""],
}
const problems = [
  ["Empty"],
  ["Text", "a\u0000ሰላም"],
  ["Pair", [-(2n ** 63n), true]],
  ["Inside", inside],
  ["Bytes", Uint8Array.of(0, 255)],
  ["Rows", [["a"], [], ["b", "c"]]],
  ["Names", names],
  ["Maybe", null],
  ["Maybe", 0],
  ["When", new Date(1)],
  ["ERR_BLOOD_RESULT"],
  ["Given", given],
  ["Named", { code: "mine", message: "other" }],
]

function thrown(call) {
  try {
    call()
  } catch (error) {
    return error
  }
  assert.fail("The call did not throw.")
}

function matches(error, [code, ...value]) {
  assert.equal(Object.getPrototypeOf(error), Error.prototype)
  assert.equal(error.code, code)
  // A Buffer is the Uint8Array of Node.
  const data = Buffer.isBuffer(error.value) ? Uint8Array.from(error.value) : error.value
  assert.deepEqual(Object.hasOwn(error, "value") ? [data] : [], value)
  assert.equal(
    error.message,
    code === "ERR_BLOOD_RESULT" ? "Blood returned a timestamp outside the Date range." : message,
  )
  assert.deepEqual(Object.keys(error), ["code", ...(value.length ? ["value"] : [])])
}

const apis = {}
let native, output
before(async () => {
  // More types in a clause change nothing for the one that occurs.
  for (const more of ["", ", std.sys.IoError, Hidden, Mixed"]) {
    const text = source.replace(/^(pub fn .* fails \{ Problem)(?= \})/gm, "$1" + more)
    const name = more && "several "
    const entry = join(dir, name.trim() + "errors.blood")
    writeFileSync(entry, text)
    const built = build({ entry, outDir: join(dir, name + "native"), release: true })
    apis[name + "native"] = require(built.binary)
    output ??= built
    const webEntry = join(dir, name.trim() + "web.blood")
    writeFileSync(webEntry, text.replace(/\/\/\/ @js await\n[^]*$/, ""))
    const wasm = buildWasm({ entry: webEntry, outDir: join(dir, name + "web"), release: true })
    const { instantiate } = await import(pathToFileURL(wasm.esm))
    apis[name + "web"] = await instantiate(readFileSync(wasm.binary))
  }
  native = apis.native
})

for (const runtime of ["native", "web", "several native", "several web"]) {
  const api = () => apis[runtime]

  test(runtime + " an error names its variant and carries the data", () => {
    const { reserve, total } = api()
    assert.equal(reserve(5, 3), 2)
    assert.equal(total(250, 2), 500)
    const stock = thrown(() => reserve(3, 5))
    assert(stock instanceof Error)
    assert.equal(stock.code, "OutOfStock")
    assert.deepEqual(stock.value, { left: 3 })
    assert.equal(stock.message, "Only 3 items are left.")
    assert.match(stock.stack, /^Error: Only 3 items are left\.\n/)
    for (const call of [() => reserve(3, 0), () => total(1, 0)]) {
      const empty = thrown(call)
      assert.equal(empty.code, "Empty")
      assert.equal(Object.hasOwn(empty, "value"), false)
      assert.equal(empty.message, "Order at least one item.")
    }
  })

  test(runtime + " every kind of result can fail with every kind of data", () => {
    const { Gate, bytes, cloned, external, optional, record, scalar, text, unit } = api()
    const calls = [
      [scalar, true],
      [unit, undefined],
      [text, "fine"],
      [(...args) => Uint8Array.from(bytes(...args)), Uint8Array.of(1, 2)],
      [optional, ["a"]],
      [record, { from: 1, to: 9, note: null }],
      [(...args) => cloned(...args, 7), 7],
      [external, Float64Array.of(0.5)],
      [Gate.find, null],
      [(...args) => new Gate(...args).state, 0],
      [(...args) => new Gate(0, given).open(...args), 1],
    ]
    for (const [call, value] of calls) {
      assert.deepEqual(call(0, given), value)
      for (const [i, problem] of problems.entries())
        matches(
          thrown(() => call(i + 1, given)),
          problem,
        )
      assert.deepEqual(call(0, given), value)
    }
  })

  test(runtime + " a failure leaves the instance usable and ends a loop", () => {
    const { Gate } = api()
    const gate = new Gate(0, given)
    matches(
      thrown(() => gate.open(8, given)),
      ["Maybe", null],
    )
    assert.equal(gate.state, 1)
    assert.equal(gate.open(0, given), 2)
    gate.open(0, given)
    matches(
      thrown(() => gate.state),
      ["Pair", [2n, false]],
    )
    const seen = []
    matches(
      thrown(() => {
        for (const n of gate) seen.push(n)
      }),
      ["Maybe", 5],
    )
    assert.deepEqual(seen, [4])
    gate.dispose()
    assert.throws(() => gate.open(1, given), { code: "ERR_BLOOD_DISPOSED" })
  })

  test(runtime + " an error without the marker keeps the general code", () => {
    const { added, decoded, found, plain, plainly, reasoned, texted } = api()
    assert.deepEqual([plain(3), plainly(3), reasoned(true), texted(true)], [3, 3, true, true])
    assert.deepEqual([decoded("12"), added(1, 2), found(3n)], [12n, 3, 3n])
    const code = "ERR_BLOOD_RESULT"
    for (const [call, message] of [
      [() => plain(4), "Plain.Large { limit: 3 }"],
      [() => plainly(4), "Plain.Large { limit: 3 }"],
      [() => reasoned(false), "no"],
      [
        () => decoded("[]"),
        "Bad { at: 0, field: Option.None, expected: i64, found: Token.OpenList }",
      ],
      [() => added(4294967295, 1), "Overflow {}"],
      [() => found(4n), "Malformed { at: 4 }"],
      [() => texted(false), '"$x" ${y} $$ ሰላም'],
    ]) {
      const error = thrown(call)
      assert.deepEqual([error.code, error.message, Object.keys(error)], [code, message, ["code"]])
    }
  })

  test(runtime + " an error of the system has the code and the property of Node", () => {
    const { listen, read, resolve } = api()
    const path = "ሰላም.txt"
    for (const [call, rest, codes] of [
      [
        read,
        { path },
        "ENOENT EACCES EPERM EEXIST ENOTDIR EISDIR ENOTEMPTY EINVAL ETIMEDOUT EAGAIN EPIPE EOF ENOSPC ERR_BLOOD_RESULT",
      ],
      [
        resolve,
        { hostname: "a.example" },
        "ENOTFOUND EINVAL EAI_AGAIN EAI_FAIL EAI_MEMORY ERR_BLOOD_RESULT",
      ],
      [listen, {}, "EADDRINUSE ECONNREFUSED ERR_BLOOD_RESULT"],
    ]) {
      const expected = codes.split(" ")
      for (const [kind, code] of expected.entries()) {
        const error = thrown(() => call(kind))
        assert.deepEqual({ ...error }, { code, ...rest })
        assert.equal(Object.getPrototypeOf(error), Error.prototype)
      }
      assert.equal(call(expected.length), expected.length)
    }
    assert.equal(thrown(() => read(0)).message, path + ": No such file or directory")
    // Each C library has its own text for a number without a name.
    assert.match(thrown(() => listen(2)).message, /^Unknown error:? 9999$/)
  })

  test(runtime + " a function fails with one of several types", () => {
    const { divide, pick } = api()
    const general = { code: "ERR_BLOOD_RESULT" }
    for (const [kind, [message, rest]] of [
      ["Other.Empty", { code: "Empty" }],
      ["Other.Long { max: 3, type: long }", { code: "Long", value: { max: 3, type: "long" } }],
      ["Other.Two { 0: -7, 1: [a, b] }", { code: "Two", value: [-7n, ["a", "b"]] }],
      ["Hidden { secret: 42, shown: 1 }", general],
      ["Open { text: open, rows: [], last: 9 }", general],
      ["Mixed.One", general],
      ["Mixed.Two { 0: [x], 1: Option.Some { value: 1 } }", general],
      ["Mixed.Three { match: 2, b: b }", general],
      ["a.txt: No such file or directory", { code: "ENOENT", path: "a.txt" }],
      ["Overflow {}", general],
      ["Malformed { at: 5 }", general],
      ["Division by zero", general],
    ].entries()) {
      for (const args of [[kind], [kind, "text"]]) {
        const error = thrown(() => pick(...args))
        assert.deepEqual([error.message, { ...error }], [message, rest])
      }
    }
    assert.deepEqual([pick(12), pick(12, "text")], ["fine", "text"])
    assert.equal(divide(7, 2), 3)
    assert.throws(() => divide(7, 0), { message: "Division by zero" })
    assert.throws(() => divide(-2147483648, -1), { message: "Overflow {}" })
  })
}

test("the bridge knows the fields of each library error", () => {
  const entry = join(dir, "library.blood")
  const names = Object.keys(libraryErrors)
  writeFileSync(
    entry,
    "namespace library\n@derive(Show)\npub struct Hidden { priv secret: u32 }\n" +
      names
        .map((name, i) => `pub fn f${i}(n: u32) -> u32 fails { ${name}, Hidden } { n }\n`)
        .join(""),
  )
  const api = require(build({ entry, outDir: join(dir, "library") }).binary)
  for (const i of names.keys()) assert.equal(api["f" + i](i), i)
})

test("the number of a system error stands for the same code in Node", () => {
  for (const name of ["EMFILE", "ENAMETOOLONG", "ECONNRESET", "EXDEV", "ENOSPC"]) {
    const error = thrown(() => native.failed(constants.errno[name]))
    assert.deepEqual({ ...error }, { code: name, path: "a" })
    assert.equal(getSystemErrorName(-constants.errno[name]), name)
  }
})

test("workers, schedulers and awaited callbacks reject with the same errors", async () => {
  const { later, split, visit } = native
  const reject = (promise) =>
    promise.then(
      () => assert.fail("The call did not reject."),
      (error) => error,
    )
  assert.deepEqual([...(await later(0, given))], [1])
  const errors = await Promise.all(problems.map((_, i) => reject(later(i + 1, given))))
  errors.forEach((error, i) => matches(error, problems[i]))
  assert.deepEqual([...(await split(Float64Array.of(1, 2)))], [2, 4])
  matches(await reject(split(new Float64Array())), ["Empty"])
  matches(await reject(split(Float64Array.of(1))), ["Named", { code: "one", message: "two" }])
  assert.equal(await visit(1, async (n) => n + 2), 3)
  matches(await reject(visit(1, async (n) => n)), ["Empty"])
  matches(await reject(visit(1, (n) => n + 1)), ["Rows", [["later"]]])
  const mine = new Error("mine")
  assert.equal(await reject(visit(1, () => Promise.reject(mine))), mine)
})

test("loaders, source imports and strict TypeScript see the codes", async () => {
  const esm = await import(pathToFileURL(output.esm))
  assert.equal(thrown(() => esm.reserve(1, 2)).code, "OutOfStock")
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { reserve } from ${JSON.stringify(pathToFileURL(entry).href)}
assert.throws(() => reserve(1, 2), { code: "OutOfStock", value: { left: 1 } })
`,
  ])
  const types = generateTypes({ entry })
  assert.equal(types, readFileSync(output.types, "utf8"))
  assert.match(types, / \* - `"OutOfStock"`: The order has more items than the stock\.\n/)
  assert.match(
    types,
    / \* Return the price of an order in cents\.\n \* @throws \{OrderError\}\n \*\//,
  )
  assert.match(types, /\n {3}\* @throws \{Problem\}\n {3}\*\/\n {2}constructor\(/)
  assert.doesNotMatch(types, /Plain|Reason/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { later, record, reserve, widen, type OrderError, type Problem, type Span } from "./native/index.js"
import type { OrderError as WebError } from "./web/index.js"
try {
  reserve(3, 5)
} catch (error) {
  const { code, value, message, stack } = error as OrderError
  const text: string = message
  const trace: string | undefined = stack
  if (code === "OutOfStock") {
    const left: number = value.left
  } else {
    const empty: "Empty" = code
    const none: undefined = value
  }
  // @ts-expect-error This code does not exist.
  if (code === "Missing") throw error
}
function show(error: Problem): string {
  switch (error.code) {
    case "Empty": return error.message
    case "Text": return error.value
    case "Pair": return String(error.value[0] + 1n)
    case "Inside": return error.value.unit === "Pixel" ? error.value.tags[0]! : String(error.value.span.to.toFixed())
    case "Bytes": return String(error.value.byteLength)
    case "Rows": return error.value[0]![0]!
    case "Names": return Object.keys(error.value).join()
    case "Maybe": return error.value === null ? "" : error.value.toFixed()
    case "When": return error.value.toISOString()
    case "Given": return typeof error.value
    case "Named": return error.value.message
  }
}
later(1, null).catch(show)
const span: Span = { from: 1 }
widen(span); widen(record(0, null))
const web: OrderError = new Error() as WebError
// @ts-expect-error A variant without data has no value.
const wrong: Extract<OrderError, { code: "Empty" }>["value"] = {}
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

test("an error type is refused wherever JavaScript cannot catch it", () => {
  const parse = (declaration) => parseModule("namespace bad\n" + declaration, "bad.blood")
  const fault = "/// @js error\n@derive(Show)\npub enum Fault { A, B(u32) }\n"
  for (const use of [
    "pub fn f(a: Fault) { }",
    "pub fn f() -> Fault { .A }",
    "pub fn f() -> Option<Fault> { .None }",
    "pub fn f() -> Vec<Fault> { [] }",
    "pub fn f() -> Result<Fault, str> { .Ok(.A) }",
    "pub fn f(a: Fault -> ()) { }",
    "pub struct R { pub a: Fault }\npub fn f(r: R) { }",
    "pub enum E { A(Fault), B }\npub fn f(e: E) { }",
    "/// @js error\npub enum E { A(Fault) }\npub fn f() -> Result<u32, E> { .Ok(1) }",
    "/// @js const\npub const A: Fault = .A\npub fn f() { }",
    "/// @js types=Fault\npub fn f<T>(a: T) { }",
  ])
    assert.throws(
      () => parse(fault + use),
      /bad\.blood:\d+:\d+: 'Fault' is an error\. Use it only in `Result<T, Fault>` or `fails \{ Fault \}`\./,
      use,
    )
  const run = "\npub fn f() -> Result<u32, Fault> { .Ok(1) }"
  for (const [declaration, message] of [
    [
      "/// @js error\npub struct Fault { pub a: u32 }",
      /3:18: Use `@js error` or `@js error=TypeError` on a public enum that/,
    ],
    ["/// @js error number\npub enum Fault { A }", /Use `@js error` or .* on a public enum/],
    ["/// @js error\npub enum Fault { A([u8]) }", /borrowed/],
    ["/// @js error\npub enum Fault { A(Fault) }", /'Fault' is an error/],
    ["/// @js error\npub enum Fault { }", /nonempty/],
    ["/// @js error\npub enum Other { A([u8]) }\npub enum Fault { A }", /borrowed/],
    ["/// @js failure\npub enum Fault { A }", /or `@js error`\.$/],
    ["/// @js error\npub fn g() { }\npub enum Fault { A }", /Use `\/\/\/ @js async/],
  ])
    assert.throws(() => parse(declaration + run), message, declaration)
  for (const type of ["u32", "Vec<str>", "Missing"])
    assert.throws(
      () => parse(`pub fn f() -> Result<u32, ${type}> { .Ok(1) }`),
      type === "Missing"
        ? /Unsupported return type 'Missing'/
        : /Use `str` or a public type with Show as the error of this Result\./,
    )
  assert.throws(
    () => parse(fault + "pub fn f() -> Result<u32, Fault> fails { Fault } { .Ok(1) }"),
    {
      message: /Use either a fails clause or a Result, not both\./,
    },
  )
  const clause = (row) => parse(fault + `pub fn f() -> u32 fails { ${row} } { 1 }`)
  for (const [row, column] of [
    ["Missing", 27],
    ["Fault, Fault", 34],
    ["str", 27],
    ["Fault, u32", 34],
    ["Malformed, std.Malformed", 38],
  ])
    assert.throws(
      () => clause(row),
      new RegExp(`bad\\.blood:5:${column}: Use public error types with Show in \`fails\`, each`),
      row,
    )
  assert.throws(() => clause(""), /5:\d+: Name a public error type with Show in `fails`\.$/)
  assert.throws(() => clause("Fault std.Overflow"), /5:33: Expected ','\. Found std\.$/)
  assert.throws(
    () => parse("pub enum Cut { A(u32 }\npub fn f() -> u32 fails { Cut, std.Overflow } { 1 }"),
    /2:\d+: Expected '\)'\. Found end of file\.$/,
  )
  // Blood can only bind an error if no other type is left.
  const hidden = "pub struct Hidden { priv a: u32 }\n"
  assert.throws(
    () => parse(`${hidden}pub fn f() -> u32 fails { other.Unknown, std.Overflow, Hidden } { 1 }`),
    /3:8: Convert 'other\.Unknown' or 'Hidden' in 'f'\. Blood can catch only one error whose/,
  )
  // Blood names the trait that the message needs.
  const silent = join(dir, "silent.blood")
  writeFileSync(
    silent,
    "namespace silent\n/// @js error\npub enum Fault { A }\npub fn f() -> Result<u32, Fault> { .Err(.A) }\n",
  )
  assert.throws(() => build({ entry: silent, outDir: join(dir, "silent") }), {
    code: "ERR_BLOOD_BUILD",
    message: /Show/,
  })
})
