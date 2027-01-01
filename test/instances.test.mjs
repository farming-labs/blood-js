import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-instances-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/instances.blood", import.meta.url), "utf8") +
  `
@derive(Show)
pub enum Fault { Empty }

pub struct Book { priv title: str }
pub fn Book.new(title: str) -> Result<Book, str> {
    if title == "" { .Err("Name the book.") } else { .Ok(Book { title: title.clone() }) }
}
/// @js get
pub fn Book.title(book: Book) -> str { book.title.clone() }

pub struct Shelf { priv titles: Vec<str>, priv at: u64 }
pub fn Shelf.new(titles: Vec<str>) -> Shelf { Shelf { titles: titles.clone(), at: 0u64 } }
/// @js iterator
pub fn Shelf.next(mut shelf: Shelf) -> Option<Book> {
    if shelf.at == shelf.titles.len() { return .None }
    shelf.at += 1u64
    .Some(Book { title: shelf.titles[shelf.at - 1u64].clone() })
}
pub fn Shelf.pick(shelf: Shelf, title: str) -> Result<Option<Book>, str> {
    if title == "" { return .Err("Pass a title.") }
    for known in shelf.titles { if known == title { return .Ok(.Some(Book { title: title.clone() })) } }
    .Ok(.None)
}
pub fn Shelf.only(title: str) -> Option<Shelf> fails { Fault } {
    if title == "" { fail .Empty }
    if title == "none" { return .None }
    let titles = Vec.new<str>()
    titles.push(title.clone())
    .Some(Shelf { titles: titles, at: 0u64 })
}
pub fn rename(book: str, change: str -> str) -> Book { Book { title: change(book) } }
/// @js types=i32 name=numbered
/// @js types=str name=quoted
pub fn label<T: Show>(value: T) -> Book { Book { title: "$value" } }

/// @js external
pub struct Ticket { priv number: i32 }
pub fn Ticket.new(number: i32) -> Ticket { Ticket { number: number } }
pub fn Ticket.read(ticket: Ticket) -> i32 { ticket.number }
pub fn Ticket.book(ticket: Ticket) -> Book { Book { title: "\${ticket.number}" } }
pub fn Shelf.ticket(shelf: Shelf) -> Ticket { Ticket { number: shelf.titles.len().to_i32() } }
pub fn claim(number: i32) -> Option<Ticket> {
    if number < 0 { .None } else { .Some(Ticket { number: number }) }
}

/// @js portable
pub struct Job { priv size: u64 }
pub fn Job.new(size: u64) -> Job { Job { size: size } }
/// @js portable
pub struct Report { priv data: Vec<u8> }
pub fn Report.new() -> Report { Report { data: Vec.new<u8>() } }
/// @js get
pub fn Report.size(report: Report) -> u64 { report.data.len() }
/// @js async
pub fn start(size: u64) -> Result<Job, str> {
    if size == 0u64 { .Err("Pass a size.") } else { .Ok(Job { size: size }) }
}
/// @js async
pub fn Job.run(job: Job) -> Report { Report { data: std.Vec.zeroed_u8(job.size) } }
/// @js async
pub fn Job.peek(job: Job, least: u64) -> Option<Report> {
    if job.size < least { .None } else { .Some(Report { data: std.Vec.zeroed_u8(job.size) }) }
}
/// @js await
pub fn ask(size: () -> u64) -> Job { Job { size: size() } }
/// @js async
pub fn crash() -> Job { assert false; Job { size: 1 } }
`
const entry = join(dir, "releases.blood")
const syncEntry = join(dir, "sync.blood")
writeFileSync(entry, source)
writeFileSync(syncEntry, source.replace(/^\/\/\/ @js (async|await)\n/gm, ""))

let native, web, output, instantiate
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const wasm = buildWasm({ entry: syncEntry, outDir: join(dir, "web"), release: true })
  const lib = await import(pathToFileURL(wasm.esm))
  instantiate = () => lib.instantiate(readFileSync(wasm.binary))
  web = await instantiate()
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " functions and methods return instances of other classes", () => {
    const { Version, Range, parseVersion } = api()
    const version = parseVersion("1.4.2")
    assert.ok(version instanceof Version)
    assert.equal(version.text, "1.4.2")
    assert.deepEqual(Reflect.ownKeys(version), [])
    const range = version.compatible()
    assert.ok(range instanceof Range && !(range instanceof Version))
    version.dispose()
    assert.equal(range.text, "^1.4.2")
    const minimum = range.minimum()
    const again = range.minimum()
    assert.ok(minimum instanceof Version && minimum !== again)
    range[Symbol.dispose]()
    minimum.dispose()
    assert.equal(again.text, "1.4.2")
    assert.throws(() => range.minimum(), { code: "ERR_BLOOD_DISPOSED" })
    assert.throws(() => version.compatible(), { code: "ERR_BLOOD_DISPOSED" })
    assert.throws(() => Range.prototype.minimum.call(again), TypeError)
  })

  test(runtime + " missing instances are null and failures create none", () => {
    const { Book, Range, Shelf, parseVersion } = api()
    for (const text of ["", "1.2", "1.2.3.4", "01.2.3", "1.+2.3", "1.2.4294967296"])
      assert.equal(parseVersion(text), null)
    assert.throws(() => new Range("2"), { code: "ERR_BLOOD_RESULT" })
    const shelf = new Shelf(["a", "ሰላም\0"])
    assert.equal(shelf.pick("ሰላም\0").title, "ሰላም\0")
    assert.equal(shelf.pick("b"), null)
    assert.throws(() => shelf.pick(""), { code: "ERR_BLOOD_RESULT", message: "Pass a title." })
    assert.ok(shelf.pick("a") instanceof Book)
    assert.equal(Shelf.only("none"), null)
    assert.throws(() => Shelf.only(""), { code: "ERR_BLOOD_RESULT", message: /Empty/ })
    assert.equal(Shelf.only("one").next().value.title, "one")
    // A returned instance does not pass through the checks of its public constructor.
    assert.throws(() => new Book(""), { code: "ERR_BLOOD_RESULT" })
    assert.equal(new Shelf([""]).next().value.title, "")
  })

  test(runtime + " an iterator can visit instances", () => {
    const { Book, Shelf } = api()
    const books = [...new Shelf(["a", "b", "c"])]
    assert.ok(books.every((book) => book instanceof Book))
    books[1].dispose()
    assert.deepEqual([books[0].title, books[2].title], ["a", "c"])
    assert.throws(() => books[1].title, { code: "ERR_BLOOD_DISPOSED" })
  })

  test(runtime + " functions with callbacks and generic functions return instances", () => {
    const { Book, rename, numbered, quoted } = api()
    const book = rename("a", (title) => rename === undefined || title + "b")
    assert.ok(book instanceof Book)
    assert.equal(book.title, "ab")
    assert.deepEqual([numbered(42).title, quoted("x").title], ["42", "x"])
  })

  test(runtime + " external values cross between classes and functions", () => {
    const { Book, Shelf, Ticket, claim } = api()
    const ticket = claim(7)
    assert.equal(Ticket.read(ticket), 7)
    const book = Ticket.book(ticket)
    assert.ok(book instanceof Book)
    Ticket.dispose(ticket)
    assert.equal(book.title, "7")
    assert.throws(() => Ticket.book(ticket), { code: "ERR_BLOOD_DISPOSED" })
    assert.equal(Ticket.read(new Shelf(["a", "b"]).ticket()), 2)
    assert.equal(claim(-1), null)
    assert.throws(() => Ticket.read(book), { code: "ERR_BLOOD_RECEIVER" })
  })
}

test("an abandoned callback creates no instance and WebAssembly keeps its error", async () => {
  const cause = new Error("stop")
  const stop = () => {
    throw cause
  }
  assert.throws(
    () => native.rename("a", stop),
    (error) => error === cause,
  )
  assert.equal(native.rename("a", String).title, "a")
  const closed = await instantiate()
  const book = closed.numbered(1)
  assert.throws(
    () => closed.rename("a", stop),
    (error) => error === cause,
  )
  assert.throws(() => book.title, { code: "ERR_BLOOD_CLOSED" })
})

test("returned instances use the original class of the environment", async () => {
  const { Version, parseVersion } = native
  assert.equal(require(output.cjs).Version, Version)
  const lib = await import(pathToFileURL(output.esm))
  assert.ok(lib.parseVersion("1.0.0") instanceof Version)
  assert.throws(() => new Version({}), { code: "ERR_INVALID_ARG_COUNT" })
  class Release extends Version {}
  assert.ok(new Release(1, 0, 0).compatible().minimum() instanceof Version)
  native.Version = class {}
  try {
    assert.ok(parseVersion("1.0.0") instanceof Version)
  } finally {
    native.Version = Version
  }
  const exits = Array.from({ length: 3 }, () =>
    once(
      new Worker(
        `
    const assert = require("node:assert/strict")
    const api = require(require("node:worker_threads").workerData)
    for (let i = 0; i < 256; i++) {
      const version = api.parseVersion("1.2." + i)
      assert.ok(version instanceof api.Version)
      assert.equal(version.compatible().text, "^1.2." + i)
      if (i % 2) version.dispose()
    }
    api.start(1n).then((job) => job.run()).then((report) => {
      assert.ok(report instanceof api.Report)
      api.start(1n)
      process.exit(7)
    })
  `,
        { eval: true, workerData: output.binary },
      ),
      "exit",
    ),
  )
  assert.deepEqual(await Promise.all(exits), [[7], [7], [7]])
  assert.ok(parseVersion("1.0.0") instanceof Version)
})

test("a worker returns instances of portable classes", async () => {
  const { Job, Report, ask, crash, start } = native
  const pending = start(3n)
  assert.ok(pending instanceof Promise)
  const job = await pending
  assert.ok(job instanceof Job)
  const running = job.run()
  await assert.rejects(job.run(), { code: "ERR_BLOOD_BUSY" })
  const report = await running
  job.dispose()
  assert.ok(report instanceof Report)
  assert.equal(report.size, 3n)
  const other = await ask(async () => 5n)
  assert.equal((await other.peek(5n)).size, 5n)
  assert.equal(await other.peek(6n), null)
  await assert.rejects(start(0n), { code: "ERR_BLOOD_RESULT" })
  await assert.rejects(start(1n, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  await assert.rejects(crash(), { code: "ERR_BLOOD_TRAP" })
  await assert.rejects(
    ask(() => Promise.reject(new Error("no size"))),
    { message: "no size" },
  )
  const controller = new AbortController()
  const aborted = Array.from({ length: 16 }, () => start(1n, controller.signal))
  controller.abort()
  for (const call of aborted) await assert.rejects(call, { code: "ERR_BLOOD_CANCELLED" })
  assert.equal((await (await start(2n)).run()).size, 2n)
})

test("garbage collection releases returned instances but not their sources", () => {
  execFileSync(process.execPath, [
    "--expose-gc",
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { Range, Version, parseVersion, start } from ${JSON.stringify(pathToFileURL(entry).href)}
const collected = new Set()
const registry = new FinalizationRegistry((name) => collected.add(name))
const range = (() => {
  const version = parseVersion("1.4.2")
  registry.register(version, "version")
  return version.compatible()
})()
const report = await (await start(8n)).run()
for (let i = 0; i < 50 && !collected.size; i++) {
  gc()
  await new Promise(setImmediate)
}
assert.deepEqual([...collected], ["version"])
assert.ok(range instanceof Range && range.minimum() instanceof Version)
assert.equal(range.text, "^1.4.2")
assert.equal(report.size, 8n)
`,
  ])
})

test("declarations name the class of each returned instance", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Book, Job, Range, Report, Shelf, Ticket, Version, ask, claim, parseVersion, start } from "./native/index.js"
import { instantiate, type Version as WebVersion } from "./web/index.js"
const parsed: Version | null = parseVersion("1.0.0")
const range: Range = new Version(1, 0, 0).compatible()
const first: Version = range.minimum()
const found: Book | null = new Shelf(["a"]).pick("a")
for (const book of new Shelf(["a"])) { const title: string = book.title }
const ticket: Ticket | null = claim(1)
if (ticket) { const book: Book = Ticket.book(ticket) }
const job: Promise<Job> = start(1n, new AbortController().signal)
const report: Promise<Report> = (await job).run()
const peeked: Promise<Report | null> = (await ask(async () => 1n)).peek(2n)
const web = await instantiate(new Uint8Array())
const remote: WebVersion | null = web.parseVersion("1.0.0")
const local: Version = web.parseVersion("1.0.0")!.compatible().minimum()
// @ts-expect-error A missing version is null.
parseVersion("1.0.0").text
// @ts-expect-error The binding keeps the numeric handle private.
const handle: bigint = range.minimum()
// @ts-expect-error A range is not a version.
const wrong: Version = new Version(1, 0, 0).compatible()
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

test("unsupported uses of a class fail at the source line", () => {
  const classes = `namespace bad
pub struct Plain { priv n: i32 }
pub fn Plain.new() -> Plain { Plain { n: 1 } }
/// @js portable
pub struct Moved { priv n: i32 }
pub fn Moved.new() -> Moved { Moved { n: 1 } }
`
  const parse = (declaration) => parseModule(classes + declaration, "bad.blood")
  for (const [type, line = 7] of [
    ["Vec<Plain>"],
    ["(Plain, i32)"],
    ["Map<str, Plain>"],
    ["Option<(Plain, i32)>"],
    ["Result<Vec<Plain>, str>"],
  ])
    assert.throws(
      () => parse(`pub fn make() -> ${type} { }`),
      new RegExp(`bad\\.blood:${line}:\\d+: 'Plain' is a class\\.`),
      type,
    )
  assert.throws(() => parse("pub fn read(plain: Plain) { }"), /'Plain' is a class\./)
  assert.throws(
    () => parse("pub struct Row { pub plain: Plain }\npub fn make() -> Row { }"),
    /'Plain' is a class\./,
  )
  assert.throws(
    () => parse("/// @js get\npub fn Plain.copy(plain: Plain) -> Option<Moved> { .None }"),
    /Return a new instance from a method instead of a property/,
  )
  for (const declaration of [
    "pub fn make() -> Plain { Plain.new() }",
    "pub fn make() -> Result<Option<Plain>, str> { .Ok(.None) }",
    "pub fn Plain.make() -> Moved { Moved.new() }".replace("()", "(plain: Plain)"),
    "pub fn Moved.make(moved: Moved) -> Plain { Plain.new() }",
  ]) {
    assert.throws(() => parse("/// @js async\n" + declaration), /@js portable/, declaration)
    const file = join(dir, "pinned.blood")
    writeFileSync(file, classes + declaration)
    const name = /fn ([\w.]+)/.exec(declaration)[1]
    assert.throws(() => generateTypes({ entry: file, async: [name] }), { code: "ERR_BLOOD_ASYNC" })
    assert.match(generateTypes({ entry: file }), /make\(\): (Plain|Moved)/)
  }
  parse("/// @js async\npub fn Plain.make() -> Moved { Moved.new() }")
})
