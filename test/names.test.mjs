import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test, { after, before } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, collectArtifacts, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-names-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/names.blood", import.meta.url), "utf8").replace(
    "/// @js enum\n",
    "/// @js enum\n@derive(std.Eq, std.Hash)\n",
  ) +
  `
/// A header with names that are no identifiers.
/// @js name=Header
pub struct RawHeader {
    /// The media type.
    /// @js name=content-type
    pub content_type: Media = .Html,
    /// @js name=second
    pub first: u32,
    /// @js name=first
    pub second: u32 = 2,
    /// @js name=class
    pub kind: str,
    /// @js name=ርዕስ
    pub title: Option<str> = .None,
}
/// @js name=MediaType
pub enum Media {
    /// A page.
    /// @js name=text/html
    Html,
    /// @js name=image/svg+xml
    Svg,
    Plain,
}
/// @js name=Message
pub enum Packet {
    /// @js name=ping
    Ping,
    /// @js name=header
    Head(RawHeader),
    /// @js name=size-hint
    Size {
        /// The number of bytes.
        /// @js name=byte-length
        byte_length: u64,
        /// @js name=scopes
        known_scopes: Set<Scope>,
    },
}
/// @js enum number name=Level
pub enum RawLevel { Low, High }
/// @js union name=Input
pub enum RawInput { Text(str), Header(RawHeader), Empty }
/// @js error name=HeaderError
@derive(Show)
pub enum Fault {
    /// @js name=ERR_EMPTY
    Empty,
    /// @js name=ERR_TOO_LONG
    TooLong {
        /// @js name=maxLength
        max_length: u64
    },
}

pub fn header(value: RawHeader) -> RawHeader { value.clone() }
/// @js types=RawHeader name=copyHeader
/// @js types=Scope name=copyScope
pub fn copy<T: Clone>(value: T) -> T { value.clone() }
pub fn parts(value: RawHeader) -> str {
    "\${value.content_type is .Svg} \${value.first} \${value.second} \${value.kind} \${value.title ?? "none"}"
}
pub fn packets(values: Vec<Packet>) -> Vec<Packet> { values.clone() }
pub fn packet(value: Packet) -> Packet { value.clone() }
pub fn sizes(values: Map<str, Packet>) -> u64 {
    let total = 0u64
    values.for_each({ _, value => if value is .Size { byte_length: n, known_scopes: s } { total += n + s.len() } })
    total
}
pub fn scopes(values: Vec<Option<Scope>>) -> Vec<Option<Scope>> { values.clone() }
pub fn level(value: RawLevel) -> RawLevel { if value is .Low { .High } else { .Low } }
pub fn input(value: RawInput) -> RawInput { value.clone() }
/// @js name=checkLength
pub fn check_length(text: str) -> u64 fails { Fault } {
    if text.len == 0 { fail .Empty }
    if text.len > 3 { fail .TooLong { max_length: 3 } }
    text.len
}
/// @js const name=DEFAULT_SCOPE
pub const FIRST_SCOPE: Scope = .Private

/// Reads a header step by step.
/// @js portable name=Reader
pub struct RawReader { priv at: u32 }
pub fn RawReader.new(at: u32) -> RawReader { RawReader { at: at } }
/// @js name=startAt
pub fn RawReader.start_at(at: u32) -> RawReader { RawReader { at: at } }
/// @js get name=position
pub fn RawReader.at(reader: RawReader) -> u32 { reader.at }
pub fn RawReader.behind(reader: RawReader, other: RawReader) -> bool { reader.at < other.at }
/// @js iterator
pub fn RawReader.step(mut reader: RawReader) -> Option<Scope> {
    reader.at += 1
    if reader.at > 3 { .None } else { .Some(.Private) }
}
/// @js async
pub fn RawReader.later(mut reader: RawReader, header: RawHeader) -> Packet {
    reader.at += header.first
    .Size { byte_length: reader.at.to_u64(), known_scopes: Set.new<Scope>() }
}
/// @js class name=Ticket
pub struct RawTicket { priv number: u32 }
pub fn ticket(reader: RawReader) -> Option<RawTicket> { if reader.at == 0 { .None } else { .Some(RawTicket { number: reader.at }) } }
pub fn RawTicket.number(ticket: RawTicket) -> u32 { ticket.number }
/// @js external name=Pool
pub struct RawPool { priv size: u32 }
pub fn RawPool.new(size: u32) -> RawPool { RawPool { size: size } }
pub fn RawPool.grow(mut pool: RawPool) -> u32 { pool.size += 1; pool.size }
`
const entry = join(dir, "names.blood")
writeFileSync(entry, source)
const least = { second: 1, class: "a" }
const full = { "content-type": "text/html", ...least, first: 2, ርዕስ: null }

let native, web, output
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source.replace(/^\/\/\/ @js async\n/gm, ""))
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " fields and variants use their JavaScript names", () => {
    const { Scope, cacheControl, copyHeader, copyScope, header } = api()
    const { packet, packets, parts, scopes, sizes } = api()
    assert.deepEqual({ ...Scope }, { Public: "public", Private: "private" })
    assert(Object.isFrozen(Scope))
    assert.equal(cacheControl({ maxAge: 60 }), "public, max-age=60")
    assert.equal(cacheControl({ maxAge: 1, scope: Scope.Private }), "private, max-age=1")
    assert.deepEqual(header(least), full)
    assert.deepEqual(Object.keys(header(least)).sort(), Object.keys(full).sort())
    const all = { ...full, "content-type": "image/svg+xml", first: 3, ርዕስ: "ሰላም" }
    assert.deepEqual(header(all), all)
    assert.deepEqual(copyHeader(all), all)
    assert.equal(copyScope("private"), "private")
    assert.equal(parts(least), "false 1 2 a none")
    assert.equal(parts(all), "true 1 3 a ሰላም")
    const messages = [
      { tag: "ping" },
      { tag: "header", value: full },
      {
        tag: "size-hint",
        value: { "byte-length": 7n, scopes: new Set(["private", "public"]) },
      },
    ]
    assert.deepEqual(packets(messages), messages)
    for (const message of messages) assert.deepEqual(packet(message), message)
    assert.equal(sizes({ a: messages[2], b: messages[0], c: messages[2] }), 18n)
    assert.deepEqual(scopes(["private", null, "public"]), ["private", null, "public"])
  })

  test(runtime + " types, unions, errors and constants use their JavaScript names", () => {
    const { DEFAULT_SCOPE, Level, checkLength, input, level } = api()
    assert.deepEqual({ ...Level }, { Low: 0, High: 1 })
    assert.equal(level(Level.Low), Level.High)
    for (const value of ["a", null, full]) assert.deepEqual(input(value), value)
    assert.equal(DEFAULT_SCOPE, "private")
    assert.equal(checkLength("abc"), 3n)
    assert.throws(() => checkLength(""), { code: "ERR_EMPTY", message: "Fault.Empty" })
    assert.throws(() => checkLength("long"), { code: "ERR_TOO_LONG", value: { maxLength: 3n } })
  })

  test(runtime + " classes and externals use their JavaScript names", () => {
    const { Pool, RawReader, Reader, Ticket, ticket } = api()
    assert.equal(RawReader, undefined)
    assert.equal(Reader.name, "Reader")
    const reader = new Reader(1)
    assert(reader instanceof Reader)
    assert(Reader.startAt(4) instanceof Reader)
    assert.equal(reader.position, 1)
    assert.equal(reader.behind(Reader.startAt(4)), true)
    assert.equal(ticket(reader).number(), 1)
    assert(ticket(reader) instanceof Ticket)
    assert.equal(ticket(new Reader(0)), null)
    assert.deepEqual([...reader], ["private", "private"])
    const pool = Pool(1)
    assert.equal(Pool.grow(pool), 2)
    Pool.dispose(pool)
    assert.throws(() => Pool.grow(pool), { code: "ERR_BLOOD_DISPOSED" })
    assert.throws(() => reader.behind({}), {
      code: "ERR_INVALID_ARG_TYPE",
      message: "Pass an instance of Reader for argument `other`.",
    })
  })

  test(runtime + " messages contain the JavaScript names", () => {
    const { cacheControl, header, packet, packets } = api()
    for (const [call, message] of [
      [() => cacheControl({ max_age: 1 }), "Pass an own property for argument `cache.maxAge`."],
      [() => header({ ...least, "content-type": 1 }), /argument `value\.content-type`/],
      [() => header({ ...least, ርዕስ: 1 }), /argument `value\.ርዕስ`/],
      [
        () => packet({ tag: "size-hint", value: { byteLength: 1n } }),
        /argument `value\.value\.byte-length`/,
      ],
    ])
      assert.throws(call, { code: "ERR_INVALID_ARG_TYPE", message })
    for (const call of [
      () => cacheControl({ maxAge: 1, scope: "Private" }),
      () => header({ ...least, "content-type": "Html" }),
      () => packet({ tag: "Ping" }),
      () => packets([{ tag: "Size" }]),
    ])
      assert.throws(call, { code: "ERR_OUT_OF_RANGE", message: /a declared enum variant/ })
  })
}

test("a worker uses the JavaScript names", async () => {
  const reader = new native.Reader(1)
  assert.deepEqual(await reader.later(least), {
    tag: "size-hint",
    value: { "byte-length": 2n, scopes: new Set() },
  })
  const { binary } = build({
    entry,
    outDir: join(dir, "selected"),
    async: ["cacheControl", "Reader.behind"],
  })
  const { Reader, cacheControl } = require(binary)
  assert.equal(await cacheControl({ maxAge: 2 }), "public, max-age=2")
  assert.equal(await new Reader(1).behind(new Reader(2)), true)
  assert.throws(
    () => build({ entry, outDir: join(dir, "missing"), async: ["RawReader.behind"] }),
    /RawReader\.behind/,
  )
})

test("loaders, source imports and strict TypeScript see the JavaScript names", async () => {
  const esm = await import(pathToFileURL(output.esm))
  assert.equal(esm.cacheControl({ maxAge: 5, scope: esm.Scope.Private }), "private, max-age=5")
  assert.deepEqual(Object.keys(esm).sort(), Object.keys(require(output.cjs)).sort())
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { Reader, Scope, header } from ${JSON.stringify(pathToFileURL(entry).href)}
assert.equal(Scope.Public, "public")
assert.equal(new Reader(3).position, 3)
assert.equal(header({ second: 1, class: "a" })["content-type"], "text/html")
`,
  ])
  const types = generateTypes({ entry })
  assert.equal(types, readFileSync(output.types, "utf8"))
  assert.doesNotMatch(types, /Raw|max_age|content_type/)
  assert.match(types, / \* - `"text\/html"`: A page\.\n/)
  assert.match(types, / {3}\* The media type\.\n {3}\*\/\n {2}"content-type"\?: MediaType/)
  assert.match(types, /\* The number of bytes\.\n {3}\*\/\n {2}"byte-length": bigint\n/)
  assert.match(types, /Reads a header step by step\.\n \*\/\nexport declare class Reader /)
  assert.match(types, /@throws \{HeaderError\}/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Level, Pool, Reader, Scope, cacheControl, checkLength, header, input, level, packets, ticket, type $Header, type CacheOptions, type Header, type HeaderError, type Input, type MediaType, type Message, type Ticket } from "./native/index.js"
import { instantiate } from "./web/index.js"
const options: CacheOptions = { maxAge: 1, scope: Scope.Private }
cacheControl(options); cacheControl({ maxAge: 1, scope: "public" })
const media: MediaType = "image/svg+xml"
const least: Header = { second: 1, class: "a", "content-type": media }
const all: $Header = header(least)
const title: string | null = all.ርዕስ
const first: number = all.first
const message: Message = { tag: "size-hint", value: { "byte-length": 1n, scopes: new Set(["private" as const]) } }
for (const item of packets([message])) if (item.tag === "size-hint") item.value["byte-length"] + 1n
const next: Level = level(Level.Low)
const any: Input = input(null)
const reader: Reader = new Reader(1)
const seen: ("public" | "private")[] = [...reader]
const pass: Ticket | null = ticket(reader)
Pool.grow(Pool(1))
try { checkLength("") } catch (error) {
  const { code, value } = error as HeaderError
  if (code === "ERR_TOO_LONG") value.maxLength + 1n
}
const web = await instantiate(new Uint8Array())
web.cacheControl({ maxAge: 1, scope: web.Scope.Public }); new web.Reader(1).position
// @ts-expect-error JavaScript does not see the Blood name of a field.
cacheControl({ max_age: 1 })
// @ts-expect-error JavaScript does not see the Blood name of a variant.
cacheControl({ maxAge: 1, scope: "Private" })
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

test("a package for several targets keeps the JavaScript names", () => {
  const { cjs, exports } = collectArtifacts({
    inputs: [output.outDir],
    outDir: join(dir, "collected"),
  })
  const api = require(cjs)
  assert.deepEqual(exports, output.exports)
  assert.deepEqual({ ...api.Scope }, { Public: "public", Private: "private" })
  assert.equal(api.cacheControl({ maxAge: 1, scope: api.Scope.Private }), "private, max-age=1")
  const input = join(dir, "tampered")
  cpSync(output.outDir, input, { recursive: true })
  const path = join(input, "package.json")
  const manifest = readFileSync(path, "utf8")
  for (const [value, message] of [
    ["private", /Invalid enum exports/],
    ["a b", /Invalid enum exports/],
    ["__proto__", /Invalid enum exports/],
    [0, /Invalid enum exports/],
    ["other", /Unexpected content in index\.cjs/],
  ]) {
    const info = JSON.parse(manifest)
    info.bloodJs.enums.Scope.Public = value
    writeFileSync(path, JSON.stringify(info, null, 2) + "\n")
    assert.throws(
      () => collectArtifacts({ inputs: [input], outDir: join(dir, "invalid") }),
      { code: "ERR_BLOOD_ARTIFACT", message },
      String(value),
    )
  }
})

test("a name that JavaScript cannot use is refused at its source line", () => {
  const parse = (declaration) => parseModule("namespace bad\n" + declaration, "bad.blood")
  const use = "\npub fn f(a: A) { }"
  const typeName = "Use `/// @js name=PublicName` once, with a valid TypeScript name."
  const above =
    "Use `/// @js name=publicName` above 'x', with letters, digits or any of `_ $ @ # : . / + -`."
  const unused = "Nothing uses this `@js` line."
  const member =
    unused +
    " It can only rename a type, field or variant that an exported function or constant uses."
  const wrong = "Invalid or duplicate field"
  for (const [declaration, line, message] of [
    ["/// @js name=a-b\npub struct A { pub x: u32 }", 2, typeName],
    ["/// @js name=$A\npub struct A { pub x: u32 }", 2, typeName],
    ["/// @js name=string\npub struct A { pub x: u32 }", 2, typeName],
    ["/// @js name=class\npub struct A { pub x: u32 }", 2, typeName],
    ["/// Docs.\n/// @js name=B name=C\npub struct A { pub x: u32 }", 3, typeName],
    [
      "/// @js name=B\npub struct A { pub x: u32 }\npub struct B { pub x: u32 }",
      4,
      "Rename 'B'. 'A' is also 'B' in JavaScript.",
    ],
    ["/// @js name=B other\npub struct A { pub x: u32 }", 2, "Replace `@js other` on a struct."],
    ["pub struct A {\n/// @js name=y\npub x: u32,\npub y: u32 }", 5, wrong + " 'y' in 'A'."],
    ["pub struct A {\n/// @js name=__proto__\npub x: u32 }", 3, above],
    ["pub enum A {\n/// @js name=C\nB,\nC }", 5, wrong + " 'C' in 'A'."],
    ["pub enum A { B {\n/// @js name=y\nx: u32,\ny: u32 } }", 5, wrong + " 'y' in 'A.B'."],
    ["pub struct A {\n/// @js\npub x: u32 }", 3, above],
    ["pub struct A {\n/// @js name=\npub x: u32 }", 3, above],
    ['pub struct A {\n/// @js name=a"b\npub x: u32 }', 3, above],
    ["pub struct A {\n/// @js name=a\\b\npub x: u32 }", 3, above],
    ["pub struct A {\n/// @js name=a%b\npub x: u32 }", 3, above],
    ["pub struct A {\n/// @js name=a b\npub x: u32 }", 3, above],
    ["pub struct A {\n/// @js name=a\n/// @js name=b\npub x: u32 }", 3, above],
    ["pub struct A {\n/// @js get\npub x: u32 }", 3, above],
    ["pub enum A { B {\n/// @js get\nx: u32 } }", 3, above],
    [
      "/// @js enum number\npub enum A {\n/// @js name=low\nLow }",
      4,
      "Remove this line. JavaScript never sees the variant names of a numeric enum.",
    ],
    [
      "/// @js union\npub enum A {\n/// @js name=text\nText(str), None }",
      4,
      "Remove this line. JavaScript never sees the variant names of a union.",
    ],
    ["pub struct A { pub x: u32 }\n/// @js name=C\npub struct B { pub x: u32 }", 3, member],
    ["pub struct A { pub x: u32 }\npub struct B {\n/// @js name=y\npub x: u32 }", 4, member],
    ["pub struct A { pub x: u32 }\npub enum B { Dot,\n/// @js name=box\nSquare(i32) }", 4, member],
    [
      "/// @js class\npub struct B {\n/// @js name=y\npriv x: u32 }\npub fn b() -> B { B { x: 1 } }\npub struct A { pub x: u32 }",
      4,
      member,
    ],
    [
      "pub struct A { pub x: u32 }\npriv struct B {\n/// @js name=y\nx: u32 }",
      4,
      unused + " Put it directly above",
    ],
    [
      "/// @js date name=Time\npub struct JSDate { pub milliseconds: i64 }\npub struct A { pub x: JSDate }",
      2,
      "Remove `name=`. JSDate has a type in JavaScript already.",
    ],
    [
      "/// @js name=g\npub struct B { priv x: u32 }\npub fn B.new() -> B { B { x: 1 } }\npub fn g() { }\npub struct A { pub x: u32 }",
      5,
      "Rename 'g'. A class already uses this export.",
    ],
    [
      "/// @js enum name=f\npub enum A { B }",
      3,
      "Rename 'f'. Another binding already uses this enum export.",
    ],
  ])
    assert.throws(
      () => parse(declaration + use),
      ({ message: text }) => {
        assert.match(text, new RegExp(`^bad\\.blood:${line}:\\d+: `), declaration)
        assert(text.includes(message), `${declaration}\n${text}`)
        return true
      },
    )
  const { functions, docs } = parse(
    "/// Docs.\n/// @js name=Other\npub struct A {\n/// Size.\n/// @js name=y\npub x: u32 }" + use,
  )
  assert.deepEqual(functions[0].params[0].type, {
    kind: "record",
    name: "Other",
    bloodName: "A",
    fields: [{ name: "y", bloodName: "x", type: "u32" }],
  })
  assert.deepEqual(Object.fromEntries(docs), { A: ["Docs."], "A.x": ["Size."] })
})
