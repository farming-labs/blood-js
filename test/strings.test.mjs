import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { build } from "@farming-labs/blood-js"
import { renderAddon } from "../dist/addon.js"
import { parseModule } from "../dist/signatures.js"

const echo = "pub fn echo(text: str) -> str { text.clone() }"
const combine = 'pub fn combine(a: str, b: str, c: str) -> str { "$a|$b|$c" }'
const callback = "pub fn label(text: str, f: str -> str) -> str { f(text) }"
const maybe = "pub fn maybe(text: Option<str>) -> Option<str> { text.clone() }"

test("the native decoder rejects malformed sequences and incomplete tails", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-utf8-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const binary = join(dir, "utf8")
  execFileSync(
    process.env.CC ?? "cc",
    ["-std=c11", "-Wall", "-Wextra", "-Werror", "-I", "native", "test/utf8.c", "-o", binary],
    { cwd: join(import.meta.dirname, "..") },
  )
  execFileSync(binary)
})

test("only plain synchronous strings use bounded local storage", () => {
  const generate = (source, workers = []) =>
    renderAddon(parseModule("namespace words\n" + source), new Set(workers))
  const single = generate(echo)
  assert.match(single, /bj_read_local_str\(env, argv\[0\]/)
  assert.match(single, /if \(v0\.data != v0_utf8\) free\(v0\.data\)/)
  assert.match(single, /free\(v\d+\.bytes\.data\)/)
  const several = generate(combine)
  assert.equal(several.match(/bj_read_local_str\(/g).length, 2)
  assert.match(several, /bj_read_str\(env, argv\[2\]/)
  for (const addon of [
    generate(echo, ["echo"]),
    generate(callback),
    generate(maybe),
    generate("pub struct Name { pub text: str }\npub fn show(value: Name) {}"),
    generate("pub struct Cell { pub id: i32 }\npub fn Cell.new(text: str) -> Cell {}"),
    generate(
      "/// @js opaque\npub struct JSValue { pub slot: u64 }\npub fn show(text: str, x: JSValue) {}",
    ),
  ]) {
    assert.match(addon, /bj_read_str\(/)
    assert.doesNotMatch(addon, /bj_read_local_str|BJ_LOCAL_STR_CAPACITY/)
  }
})

test("UTF-8 inputs round-trip across the local buffer boundary and cleanup on errors", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-strings-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const entry = join(dir, "words.blood")
  writeFileSync(
    entry,
    [
      "namespace words",
      echo,
      echo.replace("echo", "queued"),
      combine,
      maybe,
      callback,
      "pub fn checked(text: str, ok: bool) -> str { assert ok; text.clone() }",
    ].join("\n"),
  )
  const api = createRequire(import.meta.url)(
    build({ entry, outDir: join(dir, "native"), release: true, async: ["queued"] }).binary,
  )
  for (let n = 118; n <= 132; n++) {
    const prefix = "a".repeat(n)
    for (const suffix of ["", "\0b", "é", "海", "𝄞", "𝄞\0", "\ud800", "\udfffx"]) {
      const input = prefix + suffix
      assert.equal(api.echo(input), input.toWellFormed())
    }
  }
  for (let start = 0; start < 0x110000; start += 4096) {
    const scalars = Array.from({ length: 4096 }, (_, i) => i + start).filter(
      (cp) => cp < 0xd800 || cp > 0xdfff,
    )
    const chunk = "海" + String.fromCodePoint(...scalars)
    assert.equal(api.echo(chunk), chunk)
  }
  for (const n of [255, 256, 257, 65535, 65536, 65537]) {
    for (const prefix of ["", "é", "海", "𝄞", "\ud800".toWellFormed()]) {
      const input = prefix + "\0".repeat(n - Buffer.byteLength(prefix) - 4) + "𝄞"
      assert.equal(Buffer.byteLength(input), n)
      assert.equal(api.echo(input), input)
      assert.equal(await api.queued(input), input)
    }
  }
  const large = "ሰላም\0𝄞".repeat(65536)
  for (const text of ["", "a\0b", "\0\0", "海𝄞", "\ud800\0\udfff", "éሰ\0𝄞".repeat(300), large]) {
    const expected = text.toWellFormed()
    assert.equal(api.echo(text), expected)
    assert.equal(api.combine("X", text, "Y"), "X|" + expected + "|Y")
    assert.equal(api.combine(text, "𝄞", text), expected + "|𝄞|" + expected)
    assert.equal(await api.queued(text), expected)
    assert.equal(
      api.label(text, (x) => x),
      expected,
    )
    assert.equal(api.maybe(text), expected)
    assert.throws(() => api.checked(text, false), { code: "ERR_BLOOD_TRAP" })
    assert.equal(api.checked(text, true), expected)
    assert.throws(() => api.combine(text, null, "x"), {
      code: "ERR_INVALID_ARG_TYPE",
      message: /`b`/,
    })
  }
  assert.equal(api.maybe(null), null)
  for (const value of [
    null,
    undefined,
    true,
    42,
    0n,
    Symbol(),
    { toString: () => assert.fail() },
  ]) {
    assert.throws(() => api.echo(value), {
      code: "ERR_INVALID_ARG_TYPE",
      message: /a string.*text/,
    })
  }
  assert.throws(() => api.echo(), { code: "ERR_INVALID_ARG_COUNT" })
  assert.equal(api.echo("again"), "again")
})
