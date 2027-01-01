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

const dir = mkdtempSync(join(tmpdir(), "blood-js-sealed-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/search.blood", import.meta.url), "utf8") +
  `
/// @js class
pub struct Session { priv user: str }
pub fn login(user: str) -> Result<Session, str> {
    if user == "" { .Err("Enter a name.") } else { .Ok(Session { user: user.clone() }) }
}
pub fn greet(session: Session) -> str { "Hello \${session.user}" }

/// @js external
pub struct Ticket { priv seat: u32 }
pub fn book(seat: u32) -> Ticket { Ticket { seat: seat } }
pub fn Ticket.seat(ticket: Ticket) -> u32 { ticket.seat }

/// @js external
pub struct Badge { priv id: u32 }
pub fn badge(id: u32) -> Option<Badge> { if id == 0u32 { .None } else { .Some(Badge { id: id }) } }
pub fn badgeId(badge: Badge) -> u32 { badge.id }

/// @js portable
pub struct Report { priv total: u32 }
/// @js async
pub fn measure(values: Vec<u32>) -> Report {
    let total = 0u32
    for value in values { total += value }
    Report { total: total }
}
/// @js async
pub fn Report.merge(report: Report, other: Report) -> Report { Report { total: report.total + other.total } }
/// @js get
pub fn Report.total(report: Report) -> u32 { report.total }
pub fn Report.empty() -> Report { Report { total: 0 } }

/// A constructor is still allowed next to the marker.
/// @js class
pub struct Plain { priv n: u32 }
pub fn Plain.new(n: u32) -> Plain { Plain { n: n } }
/// @js get
pub fn Plain.n(plain: Plain) -> u32 { plain.n }
`
const entry = join(dir, "sealed.blood")
writeFileSync(entry, source)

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

  test(runtime + " a function returns instances that JavaScript cannot construct", () => {
    const { Index, Matches, Plain, Session, greet, login } = api()
    const index = new Index("to be or not to be")
    const found = index.find("be")
    assert.ok(found instanceof Matches)
    assert.equal(found.constructor, Matches)
    assert.equal(Matches.name, "Matches")
    assert.equal(found.count, 2)
    assert.deepEqual([...found], [3, 16])
    assert.deepEqual(index.find("t").toArray(), [0, 13])
    found.dispose()
    assert.throws(() => found.count, { code: "ERR_BLOOD_DISPOSED" })
    class Extended extends Matches {}
    for (const create of [
      () => new Matches(),
      () => new Matches([1]),
      () => Matches(),
      () => new Extended(),
      () => Reflect.construct(Matches, []),
      () => Reflect.construct(Object, [], Matches).count,
      () => new Session("ada"),
    ])
      assert.throws(create, { name: "TypeError" })
    for (const create of [() => new Matches(), () => new Session("ada")])
      assert.throws(create, {
        code: "ERR_BLOOD_CONSTRUCTOR",
        message: "Only Blood creates this value. Call an exported function that returns it.",
      })
    // A class without members still works as a token.
    const session = login("Ada")
    assert.ok(session instanceof Session)
    assert.equal(greet(session), "Hello Ada")
    assert.throws(() => login(""), { code: "ERR_BLOOD_RESULT", message: "Enter a name." })
    assert.throws(() => greet(Object.create(Session.prototype)), { code: "ERR_INVALID_ARG_TYPE" })
    session.dispose()
    assert.throws(() => greet(session), { code: "ERR_BLOOD_DISPOSED" })
    assert.equal(new Plain(7).n, 7)
  })

  test(runtime + " an external value can come only from a function", () => {
    const { Badge, Ticket, badge, badgeId, book } = api()
    const ticket = book(12)
    assert.equal(Ticket.seat(ticket), 12)
    assert.equal(badgeId(badge(3)), 3)
    assert.equal(badge(0), null)
    for (const create of [() => Ticket(1), () => Badge()])
      assert.throws(create, { name: "TypeError", code: "ERR_BLOOD_CONSTRUCTOR" })
    for (const create of [() => new Ticket(1), () => new Badge()])
      assert.throws(create, { name: "TypeError" })
    Ticket.dispose(ticket)
    assert.throws(() => Ticket.seat(ticket), { code: "ERR_BLOOD_DISPOSED" })
    const open = badge(4)
    Badge.dispose(open)
    assert.throws(() => badgeId(open), { code: "ERR_BLOOD_DISPOSED" })
  })
}

test("a worker creates and combines instances of a class without a constructor", async () => {
  const { Report, measure } = native
  const [a, b] = await Promise.all([measure(Uint32Array.of(1, 2)), measure(Uint32Array.of(39))])
  const sum = await a.merge(b)
  assert.ok(sum instanceof Report)
  assert.equal(sum.total, 42)
  assert.equal(Report.empty().total, 0)
  assert.throws(() => new Report(), { code: "ERR_BLOOD_CONSTRUCTOR" })
})

test("loaders, source imports and declarations expose the class without new", async () => {
  const esm = await import(pathToFileURL(output.esm))
  assert.ok(new esm.Index("a").find("a") instanceof esm.Matches)
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { Index, Matches, Session, login } from ${JSON.stringify(pathToFileURL(entry).href)}
assert.ok(new Index("a b a").find("a") instanceof Matches)
assert.ok(login("ada") instanceof Session)
`,
  ])
  assert.equal(generateTypes({ entry }), readFileSync(output.types, "utf8"))
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Badge, Index, Matches, Plain, Report, Session, Ticket, badge, book, greet, login, measure } from "./native/index.js"
import { instantiate } from "./web/index.js"
const found: Matches = new Index("a b").find("a")
const offsets: number[] = [...found]
const count: number = found.count
const text: string = greet(login("Ada"))
const report: Report = await measure(Uint32Array.of(1))
const empty: Report = Report.empty()
const ticket: Ticket = book(1)
const seat: number = Ticket.seat(ticket)
Ticket.dispose(ticket)
const plain: number = new Plain(1).n
const maybe: Badge | null = badge(1)
const value: unknown = found
if (value instanceof Matches) value.count
const web = await instantiate(new Uint8Array())
const other = new web.Index("a").find("a")
const item: unknown = other
if (item instanceof web.Matches) item.count
if (item instanceof web.Session) web.greet(item)
web.Report.empty().total
web.Ticket.seat(web.book(1))
// @ts-expect-error Only Blood creates this class.
new Matches()
// @ts-expect-error Only Blood creates this class.
new Session("Ada")
// @ts-expect-error Only Blood creates this class.
new web.Matches()
// @ts-expect-error Only Blood creates this class.
new web.Report()
// @ts-expect-error Only Blood creates this handle.
Ticket(1)
// @ts-expect-error Only Blood creates this handle.
web.Ticket(1)
// @ts-expect-error A private constructor cannot be extended.
class Extended extends Matches {}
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
      "esnext",
      "consumer.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})

test("a class that nothing returns fails at the source line", () => {
  const parse = (declaration) => parseModule("namespace bad\n" + declaration, "bad.blood")
  for (const marker of ["class", "portable", "external", "external portable"]) {
    const lost = `/// @js ${marker}\npub struct Lost { priv n: u32 }\n`
    for (const use of [
      "",
      "pub fn read(lost: Lost) { }",
      "pub fn Lost.read(lost: Lost) -> u32 { 1 }",
    ])
      assert.throws(
        () => parse(lost + "pub fn other() { }\n" + use),
        /bad\.blood:3:\d+: .*Return Lost from a public function or add a public Lost\.new constructor\./,
        marker + use,
      )
    parse(lost + "pub fn make() -> Lost { Lost { n: 1 } }")
  }
  const plain = "pub struct Plain { priv n: u32 }\n"
  assert.throws(
    () => parse(plain + "pub fn Plain.n(plain: Plain) -> u32 { plain.n }"),
    /bad\.blood:2:\d+: Expose every field of 'Plain'.*@js class/,
  )
  assert.throws(
    () => parse(plain + "pub fn make() -> Plain { Plain { n: 1 } }"),
    /Expose every field of 'Plain'.*@js class/,
  )
  for (const marker of ["class async", "class portable", "class name=Other async"])
    assert.throws(
      () => parse(`/// @js ${marker}\n${plain}pub fn make() -> Plain { Plain { n: 1 } }`),
      /Use `@js class`/,
      marker,
    )
  assert.throws(() => parse("/// @js class\npub enum Kind { A }\npub fn a() -> Kind { .A }"), {
    message: /on a public struct/,
  })
  assert.throws(
    () =>
      parse(
        "/// @js class\npub struct Made { priv n: u32 }\npub fn make() -> Made { Made { n: 1 } }\npub fn Made() { }",
      ),
    /A class already uses this export/,
  )
})
