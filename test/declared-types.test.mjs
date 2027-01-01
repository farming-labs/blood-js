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

const dir = mkdtempSync(join(tmpdir(), "blood-js-declared-types-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/sorting.blood", import.meta.url), "utf8") +
  `
pub struct Request {
    /// Where to send it.
    /// @js type \`/\${string}\`
    pub path: str,
    /// @js name=http-method
    /// @js type "GET" | "POST"
    pub method: str = "GET",
}
pub enum Event {
    Opened {
        /// @js type Date["getTime"] extends () => infer N ? N : never
        at: f64,
    },
    Closed,
}
/// @js param request: Partial<Request> & { path: \`/\${string}\` }
pub fn send(request: Request, max_tries: u32 = 3) -> Request { request.clone() }
pub fn event(event: Event) -> Event { event.clone() }
/// @js returns value is string
pub fn is_text(value: JSValue, check: JSValue -> bool) -> bool { check(value) }
/// @js param max_wait: 1 | 2 | 3
/// @js returns \`\${number}ms\`
/// @js async
pub fn wait(max_wait: u32 = 1) -> str { "\${max_wait}ms" }

pub struct Shelf { priv names: Vec<str>, priv at: u64 }
/// @js param names: readonly Uppercase<string>[]
pub fn Shelf.new(names: Vec<str>) -> Shelf { Shelf { names: names.clone(), at: 0u64 } }
/// @js template K extends "first" | "last"
/// @js param which: K
/// @js returns K extends "first" ? [first: string] : [last: string]
pub fn Shelf.pick(shelf: Shelf, which: str) -> Vec<str> {
    let at = if which == "first" { 0u64 } else { shelf.names.len() - 1u64 }
    let out = Vec.new<str>()
    out.push(shelf.names[at].clone())
    out
}
/// @js get
/// @js returns Uppercase<string>
pub fn Shelf.title(shelf: Shelf) -> str { shelf.names[0].clone() }
/// @js set name=title
/// @js param title: string
pub fn Shelf.set_title(mut shelf: Shelf, title: str) { shelf.names[0] = title.clone() }
/// @js iterator
/// @js returns Uppercase<string>
pub fn Shelf.next(mut shelf: Shelf) -> Option<str> {
    if shelf.at == shelf.names.len() { return .None }
    shelf.at += 1u64
    .Some(shelf.names[shelf.at - 1u64].clone())
}
/// @js template T
/// @js param value: T
/// @js returns T
pub fn Shelf.echo(value: JSValue) -> JSValue { value }
`
const entry = join(dir, "declared.blood")
writeFileSync(entry, source)
let native, web, output, wasm
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source.replace("/// @js async\n", ""))
  wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
})

for (const runtime of ["native", "web"])
  test(runtime + " values keep the checks of their Blood types", async () => {
    const { Shelf, event, isText, send, sortBy, wait } = runtime === "native" ? native : web
    const users = [{ name: "Sol" }, { name: "Ada" }, { name: "Ki" }]
    const sorted = sortBy(users, (user) => user.name)
    assert.deepEqual(sorted, [users[1], users[2], users[0]])
    assert.equal(sorted[0], users[1])
    assert.deepEqual(send({ path: "x" }), { path: "x", "http-method": "GET" })
    assert.deepEqual(send({ path: "", "http-method": "ANY" }), { path: "", "http-method": "ANY" })
    assert.throws(() => send({ path: 1 }), { code: "ERR_INVALID_ARG_TYPE" })
    assert.deepEqual(event({ tag: "Opened", value: { at: 1 } }).value, { at: 1 })
    assert.equal(
      isText("a", (value) => typeof value === "string"),
      true,
    )
    assert.equal(await wait(7), "7ms")
    const shelf = new Shelf(["a", "b"])
    assert.deepEqual(shelf.pick("last"), ["b"])
    shelf.title = "c"
    assert.deepEqual([shelf.title, ...shelf], ["c", "c", "b"])
    assert.equal(Shelf.echo(users), users)
  })

test("declarations contain the types from the source", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  const bindings = readFileSync(wasm.types, "utf8")
  const sortBy = "sortBy<T>(items: readonly T[], key: (item: T) => string): T[]\n"
  for (const text of [types, bindings]) {
    assert.ok(text.includes(sortBy))
    assert.ok(text.includes("  /**\n   * Where to send it.\n   */\n  path: `/${string}`\n"))
    assert.ok(text.includes('"http-method"?: "GET" | "POST" | undefined\n'))
    // A result repeats the types of its fields, but always has all of them.
    assert.ok(text.includes('"http-method": "GET" | "POST"\n'))
    assert.ok(!text.includes("@js"))
  }
  assert.ok(
    types.includes(
      "wait(maxWait?: 1 | 2 | 3, $signal?: globalThis.AbortSignal): Promise<`${number}ms`>\n",
    ),
  )
  assert.ok(bindings.includes("wait(maxWait?: 1 | 2 | 3): `${number}ms`\n"))
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Shelf, event, isText, send, sortBy, wait } from "./native/index.js"
import { instantiate } from "./web/index.js"
const users = [{ name: "Ada", age: 36 }] as const
const ages: 36[] = sortBy(users, (user) => user.name).map((user) => user.age)
const method: "GET" | "POST" = send({ path: "/a" }, 2)["http-method"]
const value: unknown = "a"
if (isText(value, (v) => typeof v === "string")) { const text: string = value }
const delay: \`\${number}ms\` = await wait(2, new AbortController().signal)
const shelf = new Shelf(["A", "B"])
const [first]: [first: string] = shelf.pick("first")
const title: Uppercase<string> = shelf.title
shelf.title = "any"
const all: Uppercase<string>[] = [...shelf]
const echoed: { a: 1 } = Shelf.echo({ a: 1 } as const)
const opened = event({ tag: "Opened", value: { at: 1 } })
if (opened.tag === "Opened") { const at: number = opened.value.at }
const web = await instantiate(new Uint8Array())
const names: string[] = web.sortBy(["a"], (text) => text.toUpperCase())
const same: 1 = web.Shelf.echo(1 as const)
// @ts-expect-error The key has to be text.
sortBy(users, (user) => user.age)
// @ts-expect-error A path starts with a slash.
send({ path: "a" })
// @ts-expect-error Only three waits exist.
wait(4)
// @ts-expect-error The names are uppercase.
new Shelf(["a"])
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("unsupported lines fail at their source line", () => {
  const classes = `namespace bad
pub struct Shelf { priv n: i32 }
pub fn Shelf.new(n: i32) -> Shelf { Shelf { n } }
`
  const parse = (declaration) => parseModule(classes + declaration, "bad.blood")
  const param =
    "Use `/// @js param items: T[]` once for a parameter, with a complete TypeScript type."
  const returns = "Use `/// @js returns T[]` once, with a complete TypeScript type."
  const field =
    'Use `/// @js type "GET" | "POST"` once above \'n\', with a complete TypeScript type.'
  const fixed =
    "Remove `@js returns`. A constructor, a setter and a method with `@js this` have a fixed result."
  const generic =
    "Remove `@js template`. TypeScript allows no type parameters on a constructor, a property or an iterator."
  for (const [declaration, line, message] of [
    ["/// @js param n number\npub fn f(n: i32) { }", 4, param],
    ["/// @js param n:\npub fn f(n: i32) { }", 4, param],
    ["/// @js param n: A\n/// @js param n: B\npub fn f(n: i32) { }", 5, param],
    ["/// @js returns\npub fn f() { }", 4, returns],
    ["/// @js returns A\n/// @js returns B\npub fn f() { }", 5, returns],
    ["/// @js returns {\npub fn f() { }", 4, returns],
    ["/// @js returns A }\npub fn f() { }", 4, returns],
    ["/// @js returns A; B\npub fn f() { }", 4, returns],
    ["/// @js returns A, B\npub fn f() { }", 4, returns],
    ["/// @js returns A // note\npub fn f() { }", 4, returns],
    ["/// @js returns A /* note */\npub fn f() { }", 4, returns],
    ['/// @js returns "a\npub fn f() { }', 4, returns],
    ["/// @js returns Map<string, [number)>\npub fn f() { }", 4, returns],
    [
      "/// @js template\npub fn f() { }",
      4,
      "Use `/// @js template T` once, with the TypeScript type parameters.",
    ],
    [
      "/// @js param m: 1\npub fn f(n: i32) { }",
      4,
      "'f' has no parameter 'm'. Use a name from the Blood declaration.",
    ],
    [
      "/// @js param shelf: 1\npub fn Shelf.size(shelf: Shelf) -> i32 { 1 }",
      4,
      "'Shelf.size' has no parameter 'shelf'. Use a name from the Blood declaration.",
    ],
    [
      "/// @js type A\npub fn f() { }",
      4,
      "Put `@js type` above a field. Use `@js param` and `@js returns` above a function.",
    ],
    ["/// @js this\n/// @js returns A\npub fn Shelf.run(shelf: Shelf) { }", 6, fixed],
    [
      "/// @js get name=n\npub fn Shelf.n(shelf: Shelf) -> i32 { 1 }\n/// @js set name=n\n/// @js returns A\npub fn Shelf.set(mut shelf: Shelf, n: i32) { }",
      8,
      fixed,
    ],
    ["/// @js get\n/// @js template T\npub fn Shelf.n(shelf: Shelf) -> i32 { 1 }", 6, generic],
    [
      "/// @js iterator\n/// @js template T\npub fn Shelf.next(mut shelf: Shelf) -> Option<i32> { .None }",
      6,
      generic,
    ],
    ["pub struct R {\n/// @js type\npub n: i32 }\npub fn f(r: R) { }", 5, field],
    ["pub struct R {\n/// @js type A\n/// @js type B\npub n: i32 }\npub fn f(r: R) { }", 5, field],
    ["pub struct R {\n/// @js type A)\npub n: i32 }\npub fn f(r: R) { }", 5, field],
  ])
    assert.throws(
      () => parse(declaration),
      (error) => {
        assert.match(error.message, new RegExp(`^bad\\.blood:${line}:\\d+: `), declaration)
        assert.equal(error.message.replace(/^bad\.blood:\d+:\d+: /, ""), message, declaration)
        return true
      },
    )
  for (const declaration of [
    "/// @js type A\npub struct R { pub n: i32 }\npub fn f(r: R) { }",
    "pub enum E {\n/// @js type A\nOne, Two }\npub fn f(e: E) { }",
    "pub struct Unused {\n/// @js type A\npub n: i32 }\npub fn f() { }",
    "/// @js types=i32 name=a\n/// @js returns A\npub fn f<T>(n: T) -> T { n }",
  ])
    assert.throws(() => parse(declaration), /^SyntaxError: bad\.blood:[45678]:\d+: /, declaration)
  parse(
    "/// @js returns Array<() => void> | { a: 1; b: [2, 3] } | '}' | `${\">\"}`\npub fn f() { }",
  )
})
