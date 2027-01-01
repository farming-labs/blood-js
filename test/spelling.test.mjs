import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-spelling-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const variants = "Ok NotFound HTTPError Utf8 Http2Stream Snake_Name X509 lower r#match".split(" ")
const styles = {
  lowercase: "ok notfound httperror utf8 http2stream snakename x509 lower match",
  UPPERCASE: "OK NOTFOUND HTTPERROR UTF8 HTTP2STREAM SNAKENAME X509 LOWER MATCH",
  camelCase: "ok notFound httpError utf8 http2Stream snakeName x509 lower match",
  snake_case: "ok not_found http_error utf8 http2_stream snake_name x509 lower match",
  SCREAMING_SNAKE_CASE: "OK NOT_FOUND HTTP_ERROR UTF8 HTTP2_STREAM SNAKE_NAME X509 LOWER MATCH",
  "kebab-case": "ok not-found http-error utf8 http2-stream snake-name x509 lower match",
}
const source = `namespace spelling
${Object.keys(styles)
  .map(
    (style, i) => `/// @js case=${style}
pub enum Style${i} { ${variants.join(", ")} }
pub fn echo${i}(values: Vec<Style${i}>) -> Vec<Style${i}> { values.clone() }
pub fn first${i}(value: Style${i}) -> bool { value is .Ok }
`,
  )
  .join("")}
/// Where a response comes from.
/// @js enum case=kebab-case name=Origin
@derive(std.Eq, std.Hash)
pub enum Source {
    /// A copy on the disk.
    DiskCache,
    /// @js name=Net
    RemoteServer,
}
/// @js case=snake_case
pub enum Event {
    Idle,
    LineAdded { line_text: str },
    SizeChanged(u32, u32),
}
/// @js error
/// @js case=SCREAMING_SNAKE_CASE
@derive(Show)
pub enum Failure { OutOfStock { left: u32 }, Closed }
pub fn origins(values: Set<Source>) -> Map<str, Source> {
    let out = Map.new<str, Source>()
    if values.contains(.DiskCache) { out.insert("a", .RemoteServer) }
    out
}
pub fn event(value: Event) -> Event { value.clone() }
pub fn take(left: u32) -> u32 fails { Failure } {
    if left == 0u32 { fail .Closed }
    if left < 3u32 { fail .OutOfStock { left: left } }
    left - 3u32
}
`
const entry = join(dir, "spelling.blood")
writeFileSync(entry, source)
let native, web, output
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.cjs)
  const wasm = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  web = await instantiate(readFileSync(wasm.binary))
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)
  test(runtime + " variants use the chosen spelling", () => {
    for (const [i, [style, text]] of Object.entries(styles).entries()) {
      const names = text.split(" ")
      assert.deepEqual(api()["echo" + i](names), names, style)
      assert.deepEqual(
        names.map((name) => api()["first" + i](name)),
        names.map((_, n) => !n),
      )
      for (const wrong of ["Ok", "HTTPError", "Not_Found"])
        if (!names.includes(wrong))
          assert.throws(() => api()["first" + i](wrong), { code: "ERR_OUT_OF_RANGE" })
    }
  })

  test(runtime + " tags, codes and exported enums use the spelling", () => {
    const { Origin, event, origins, take } = api()
    assert.deepEqual({ ...Origin }, { DiskCache: "disk-cache", RemoteServer: "Net" })
    assert.deepEqual(origins(new Set(["disk-cache"])), { a: Origin.RemoteServer })
    for (const value of [
      { tag: "idle" },
      { tag: "line_added", value: { line_text: "a" } },
      { tag: "size_changed", value: [1, 2] },
    ])
      assert.deepEqual(event(value), value)
    assert.throws(() => event({ tag: "Idle" }), {
      message: "Pass a declared enum variant for argument `value.tag`.",
    })
    assert.equal(take(3), 0)
    assert.throws(() => take(2), { code: "OUT_OF_STOCK", value: { left: 2 } })
    assert.throws(() => take(0), { code: "CLOSED" })
  })
}

test("declarations use the spelling and keep the documentation", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  for (const [i, text] of Object.values(styles).entries()) {
    const union = text
      .split(" ")
      .map((name) => JSON.stringify(name))
      .join(" | ")
    assert.ok(types.includes(`export type Style${i} = ${union}\n`))
  }
  assert.match(types, / \* - `Origin\.DiskCache`: A copy on the disk\.\n/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Origin, event, origins, take, type Event, type Failure } from "./native/index.js"
const disk: "disk-cache" = Origin.DiskCache
const net: "Net" | undefined = origins(new Set([disk])).a === "Net" ? "Net" : undefined
function text(value: Event) { return value.tag === "line_added" ? value.value.line_text : value.tag }
text(event({ tag: "size_changed", value: [1, 2] }))
try { take(0) } catch (error) {
  const failure = error as Failure
  const left: number = failure.code === "OUT_OF_STOCK" ? failure.value.left : 0
}
// @ts-expect-error The name from Blood has another spelling.
event({ tag: "Idle" })
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("mistakes with a spelling fail at their source line", () => {
  const once =
    "Use `/// @js case=kebab-case` once, on a public enum. Choose from `lowercase`, `UPPERCASE`, `camelCase`, `snake_case`, `SCREAMING_SNAKE_CASE` and `kebab-case`."
  const hidden = "Remove `case=`. JavaScript never sees the variant names of this enum."
  for (const [text, line, message] of [
    ["/// @js case=kebab\npub enum E { A }\npub fn f(e: E) { }", 2, once],
    ["/// @js case=\npub enum E { A }\npub fn f(e: E) { }", 2, once],
    ["/// @js case=toString\npub enum E { A }\npub fn f(e: E) { }", 2, once],
    ["/// @js case=lowercase case=UPPERCASE\npub enum E { A }\npub fn f(e: E) { }", 2, once],
    ["/// @js case=lowercase\npub struct S { pub a: u8 }\npub fn f(s: S) { }", 2, once],
    ["/// @js union case=lowercase\npub enum E { A(u8), B(str) }\npub fn f(e: E) { }", 2, hidden],
    [
      "/// @js case=lowercase\n/// @js enum number\npub enum E { A }\npub fn f(e: E) { }",
      2,
      hidden,
    ],
    [
      "/// @js case=lowercase\npub enum E {\n  AB,\n  Ab,\n}\npub fn f(e: E) { }",
      5,
      "Invalid or duplicate field 'ab' in 'E'.",
    ],
    [
      "/// @js case=lowercase\npub enum E { A }\npub fn f() { }",
      2,
      "Nothing uses this `@js` line. It can only rename a type, field or variant that an exported function or constant uses.",
    ],
  ])
    assert.throws(
      () => parseModule("namespace bad\n" + text, "bad.blood"),
      (error) => {
        const found = error.message.replace(/^(bad\.blood:\d+):\d+: /, "$1: ")
        assert.equal(found, `bad.blood:${line}: ${message}`)
        return true
      },
    )
})
