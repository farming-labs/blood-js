import assert from "node:assert/strict"
import { pbkdf2 } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { build, buildWasm } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-moved-instances-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/playlist.blood", import.meta.url), "utf8") +
  `
/// @js error
@derive(Show)
pub enum Refusal { Empty }

pub struct Draft { priv lines: Vec<str> }
pub fn Draft.new(move lines: Vec<str> = []) -> Draft { Draft { lines: move lines } }
/// @js get name=lines
pub fn Draft.read_lines(draft: Draft) -> Vec<str> { draft.lines.clone() }
/// Return the text.
pub fn Draft.finish(move draft: Draft, limit: u32 = 3) -> Vec<str> requires draft.lines.len() <= limit.to_u64() {
    draft.lines
}
pub fn Draft.plus(move draft: Draft, move line: str) -> Draft { draft.lines.push(move line); draft }
pub fn Draft.replace(mut draft: Draft, move other: Draft) { draft.lines = other.lines }

/// Join up to three drafts.
pub fn combine(move first: Draft, move second: Option<Draft> = .None, third: Option<Draft> = .None) -> Draft {
    if move second is .Some(more) { for line in move more.lines { first.lines.push(move line) } }
    if third is .Some(more) { for line in more.lines { first.lines.push(line.clone()) } }
    first
}
pub fn maybe(move draft: Option<Draft>, most: u32) -> i32 requires most < 9 {
    if move draft is .Some(known) { known.lines.len().to_i32() } else { -1 }
}
pub fn publish(move draft: Draft, ok: bool) -> Result<u32, str> {
    if ok { .Ok(draft.lines.len().to_u32()) } else { .Err("Refused") }
}
pub fn check(move draft: Draft) -> u32 fails { Refusal } {
    if draft.lines.len() == 0 { fail .Empty }
    draft.lines.len().to_u32()
}
pub fn review(move draft: Draft, accept: Vec<str> -> bool fails E) -> bool fails E { accept(draft.lines)? }
pub fn trust(move draft: Draft, other: Draft, accept: Vec<str> -> bool) -> bool {
    accept(draft.lines) && accept(other.lines)
}
pub fn crash(move draft: Draft, other: Draft) -> u32 { assert draft.lines.len() == 99; 1 }
/// @js types=u32
pub fn either<T: Clone>(move draft: Draft, value: T) -> (u32, T) { (draft.lines.len().to_u32(), value.clone()) }

pub struct Book { priv pages: Vec<str> }
pub fn Book.new(move draft: Draft) -> Result<Book, str> {
    if draft.lines.len() == 0 { return .Err("Write something first.") }
    .Ok(Book { pages: draft.lines })
}
pub fn Book.split(move book: Book) -> Vec<Draft> {
    let parts = Vec.new<Draft>()
    for page in move book.pages { parts.push(Draft { lines: [move page] }) }
    parts
}

/// @js external
pub struct Ticket { priv code: str }
pub fn Ticket.new(code: str) -> Ticket { Ticket { code: code.clone() } }
pub fn Ticket.redeem(move ticket: Ticket) -> str { ticket.code }
pub fn exchange(move ticket: Ticket, other: Option<Ticket>) -> Ticket {
    if other is .Some(more) { ticket.code.push(more.code) }
    ticket
}

/// @js portable
pub struct Job { priv numbers: Vec<u32> }
pub fn Job.new(move numbers: Vec<u32>) -> Job { Job { numbers: move numbers } }
/// @js get
pub fn Job.size(job: Job) -> u32 { job.numbers.len().to_u32() }
/// @js async
pub fn Job.total(move job: Job, limit: u32) -> u32 requires job.numbers.len() < limit.to_u64() {
    let sum = 0u32
    for n in job.numbers { sum += n }
    sum
}
/// @js async
pub fn merge(move a: Job, move b: Option<Job>) -> Job {
    if move b is .Some(more) { for n in more.numbers { a.numbers.push(n) } }
    a
}
/// @js await
pub fn ask(move job: Job, next: u32 -> u32) -> u32 { next(job.numbers[0]) }
/// @js async
pub fn burst(move job: Job, other: Job) { assert job.numbers.len() == other.numbers.len() }
/// @js async
pub fn refuse(move job: Job) -> u32 fails { Refusal } {
    if job.numbers.len() < 99 { fail .Empty }
    1
}
`
const entry = join(dir, "drafts.blood")
const disposed = { code: "ERR_BLOOD_DISPOSED" }
const message = "This instance is disposed. Create a new instance."

let native, web, output, instantiate
before(async () => {
  writeFileSync(entry, source)
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source.replace(/^\/\/\/ @js (async|await)\n/gm, ""))
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  const lib = await import(pathToFileURL(wasm.esm))
  instantiate = () => lib.instantiate(readFileSync(wasm.binary))
  web = await instantiate()
})

test("a method that owns its receiver ends the instance", () => {
  for (const { Draft, Playlist, either } of [native, web]) {
    const draft = new Draft(["a", "b"])
    assert.deepEqual(draft.lines, ["a", "b"])
    assert.deepEqual(draft.finish(), ["a", "b"])
    assert.throws(() => draft.lines, { ...disposed, message })
    assert.throws(() => draft.finish(), disposed)
    assert.throws(() => draft.plus("c"), disposed)
    assert.throws(() => new Draft().replace(draft), disposed)
    draft.dispose()
    draft[Symbol.dispose]()

    // Each step of a chain returns another instance.
    const first = new Draft()
    const last = first.plus("x").plus("y")
    assert(last instanceof Draft)
    assert.deepEqual(last.lines, ["x", "y"])
    assert.throws(() => first.lines, disposed)
    assert.deepEqual(either(last, 7), [2, 7])
    assert.throws(() => last.lines, disposed)

    const song = (title) => ({ title, seconds: 1 })
    const list = new Playlist([song("a")])
    const other = new Playlist([song("b"), song("c")])
    list.append(other)
    assert.deepEqual(list.titles, ["a", "b", "c"])
    assert.throws(() => other.titles, disposed)
    assert.deepEqual(list.finish(), [song("a"), song("b"), song("c")])
    assert.throws(() => list.add(song("d")), disposed)
  }
})

test("parameters and options give their instances away", () => {
  for (const { Draft, combine, maybe } of [native, web]) {
    const make = (...texts) => texts.map((text) => new Draft([text]))
    const [a, b, c] = make("a", "b", "c")
    assert.deepEqual(combine(a, b, c).lines, ["a", "b", "c"])
    assert.throws(() => a.lines, disposed)
    assert.throws(() => b.lines, disposed)
    assert.deepEqual(c.lines, ["c"])
    const [d, e, f] = make("d", "e", "f")
    assert.deepEqual(combine(d).lines, ["d"])
    assert.deepEqual(combine(e, undefined, c).lines, ["e", "c"])
    assert.deepEqual(combine(f, null, null).lines, ["f"])
    for (const item of [d, e, f]) assert.throws(() => item.lines, disposed)
    assert.equal(maybe(c, 1), 1)
    assert.throws(() => c.lines, disposed)
    assert.equal(maybe(null, 1), -1)
  }
})

test("a call that never runs leaves its instances usable", () => {
  for (const { Draft, Playlist, Ticket, combine, maybe, publish } of [native, web]) {
    const draft = new Draft(["a", "b", "c", "d"])
    const other = new Draft(["x"])
    const gone = new Draft()
    gone.dispose()
    const invalid = { code: "ERR_INVALID_ARG_TYPE" }
    for (const [call, error] of [
      [() => draft.finish(), { name: "RangeError", code: "ERR_BLOOD_REQUIRES" }],
      [() => draft.finish(-1), { code: "ERR_OUT_OF_RANGE" }],
      [() => draft.finish(1, 2), { code: "ERR_INVALID_ARG_COUNT" }],
      [() => maybe(draft, 9), { code: "ERR_BLOOD_REQUIRES" }],
      [() => maybe(null, 9), { code: "ERR_BLOOD_REQUIRES" }],
      [() => publish(draft, 1), invalid],
      [() => publish(draft), { code: "ERR_INVALID_ARG_COUNT" }],
      [() => combine(draft, draft), { ...invalid, message: /separate instance .* `second`/ }],
      [() => combine(draft, null, draft), { ...invalid, message: /separate instance .* `third`/ }],
      [() => combine(draft, other, other), invalid],
      [() => combine(draft, other, gone), disposed],
      [() => combine(draft, new Playlist()), invalid],
      [() => combine(draft, Ticket("a")), invalid],
      [() => draft.replace(draft), invalid],
      [() => draft.replace(gone), disposed],
    ])
      assert.throws(call, error, `${call}`)
    assert.deepEqual(other.lines, ["x"])
    assert.deepEqual(draft.finish(4), ["a", "b", "c", "d"])
  }
})

test("a function that fails has its instances already", () => {
  for (const { Draft, check, publish, review } of [native, web]) {
    for (const [call, error] of [
      [(draft) => publish(draft, false), { code: "ERR_BLOOD_RESULT", message: "Refused" }],
      [(draft) => check(draft), { code: "Empty" }],
    ]) {
      const draft = new Draft()
      assert.throws(() => call(draft), error)
      assert.throws(() => draft.lines, disposed)
    }
    assert.equal(check(new Draft(["a"])), 1)
    const draft = new Draft(["a"])
    const cause = new Error("stop")
    assert.throws(
      () =>
        review(draft, () => {
          throw cause
        }),
      (error) => error === cause,
    )
    assert.throws(() => draft.lines, disposed)

    // The call still holds the instance while JavaScript runs.
    const held = new Draft(["b"])
    const codes = []
    const accept = (lines) => {
      for (const call of [() => held.lines, () => held.finish(), () => held.dispose()])
        try {
          call()
        } catch ({ code, message }) {
          codes.push(code ?? message)
        }
      return lines.length === 1
    }
    assert.equal(review(held, accept), true)
    assert.deepEqual(codes, Array(3).fill("ERR_BLOOD_BUSY"))
    assert.throws(() => held.lines, disposed)
  }
})

test("constructors, lists of instances and externals take instances over", () => {
  for (const { Book, Draft, Ticket, exchange } of [native, web]) {
    const draft = new Draft(["a", "b"])
    const book = new Book(draft)
    assert.throws(() => draft.lines, disposed)
    const parts = book.split()
    assert.throws(() => book.split(), disposed)
    assert.deepEqual(
      parts.map((part) => part.lines),
      [["a"], ["b"]],
    )
    const empty = new Draft()
    assert.throws(() => new Book(empty), { message: "Write something first." })
    assert.throws(() => empty.lines, disposed)

    const [ticket, other] = [Ticket("a"), Ticket("b")]
    const both = exchange(ticket, other)
    assert.throws(() => Ticket.redeem(ticket), disposed)
    assert.throws(() => exchange(both, both), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(Ticket.redeem(both), "ab")
    assert.equal(Ticket.redeem(other), "b")
    for (const item of [ticket, both, other]) Ticket.dispose(item)
  }
})

test("a trap closes every instance of the call", async () => {
  const { Draft, crash, trust } = native
  const make = () => [new Draft(["a"]), new Draft(["b"]), new Draft(["c"])]
  const [draft, other, bystander] = make()
  assert.throws(() => crash(draft, other), { code: "ERR_BLOOD_TRAP" })
  for (const item of [draft, other]) assert.throws(() => item.lines, disposed)
  assert.deepEqual(bystander.lines, ["c"])
  const [second, third] = make()
  const cause = new Error("stop")
  assert.throws(
    () =>
      trust(second, third, () => {
        throw cause
      }),
    (error) => error === cause,
  )
  for (const item of [second, third]) assert.throws(() => item.lines, disposed)
  const closed = await instantiate()
  const item = new closed.Draft()
  assert.throws(() => closed.crash(item, new closed.Draft()), { code: "ERR_BLOOD_TRAP" })
  assert.throws(() => item.lines, { code: "ERR_BLOOD_CLOSED" })
})

// An aborted job keeps its instances until the thread is done with them.
async function idle(call) {
  for (;;) {
    try {
      return call()
    } catch (error) {
      if (error.code !== "ERR_BLOOD_BUSY") throw error
    }
    await new Promise(setImmediate)
  }
}

test("a worker takes instances over", async () => {
  const { Job, ask, burst, merge, refuse } = native
  const make = (...numbers) => new Job(Uint32Array.from(numbers))
  const job = make(1, 2, 3)
  const pending = job.total(9)
  assert.throws(() => job.size, { code: "ERR_BLOOD_BUSY" })
  assert.equal(await pending, 6)
  assert.throws(() => job.size, disposed)
  job.dispose()

  const [a, b] = [make(1, 2), make(3)]
  const controller = AbortSignal.abort()
  for (const [call, error] of [
    [() => a.total(2), { name: "RangeError", code: "ERR_BLOOD_REQUIRES" }],
    [() => a.total("2"), { code: "ERR_INVALID_ARG_TYPE" }],
    [() => a.total(9, controller), { code: "ERR_BLOOD_CANCELLED" }],
    [() => merge(a, a), { code: "ERR_INVALID_ARG_TYPE" }],
    [() => merge(a, b, controller), { code: "ERR_BLOOD_CANCELLED" }],
  ])
    await assert.rejects(call, error, `${call}`)
  assert.deepEqual([a.size, b.size], [2, 1])
  const both = await merge(a, b)
  for (const item of [a, b]) assert.throws(() => item.size, disposed)
  assert.equal((await merge(both, null)).size, 3)
  assert.throws(() => both.size, disposed)

  const refused = make(1)
  await assert.rejects(refuse(refused), { code: "Empty" })
  assert.throws(() => refused.size, disposed)
  const [broken, near] = [make(1, 2), make(3)]
  await assert.rejects(burst(broken, near), { code: "ERR_BLOOD_TRAP" })
  for (const item of [broken, near]) assert.throws(() => item.size, disposed)

  // An aborted call goes on with the instance and ends it.
  const abort = new AbortController()
  const entered = Promise.withResolvers()
  const late = make(5)
  const held = ask(
    late,
    (n) => {
      entered.resolve(n)
      return new Promise(() => {})
    },
    abort.signal,
  )
  assert.equal(await entered.promise, 5)
  abort.abort()
  await assert.rejects(held, { code: "ERR_BLOOD_CANCELLED" })
  await idle(() => late.dispose())
  assert.throws(() => late.size, disposed)
  assert.equal(await ask(make(4), async (n) => n * 2), 8)

  // Blood never sees a job that is aborted while it waits for a thread.
  const others = Array.from(
    { length: 16 },
    () => new Promise((resolve) => pbkdf2("a", "b", 50000, 64, "sha512", resolve)),
  )
  const stop = new AbortController()
  const waiting = make(7, 8)
  const queued = waiting.total(9, stop.signal)
  stop.abort()
  await assert.rejects(queued, { code: "ERR_BLOOD_CANCELLED" })
  assert.equal(await idle(() => waiting.size), 2)
  assert.equal(await waiting.total(9), 15)
  await Promise.all(others)
})

test("the store gives the place of a moved instance to a new one only once", async () => {
  setFlagsFromString("--expose-gc")
  const collect = runInNewContext("gc")
  for (const { Draft } of [native, web]) {
    const kept = []
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 2000; i++) {
        const draft = new Draft([`${round}-${i}`])
        if (i % 4 === 0) kept.push([draft, `${round}-${i}`])
        else if (i % 4 === 1) draft.finish()
        else if (i % 4 === 2) draft.dispose()
      }
      collect()
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert(kept.every(([draft, text]) => draft.lines.join() === text))
    for (const [draft, text] of kept) assert.deepEqual(draft.finish(), [text])
    assert.deepEqual(new Draft(["last"]).finish(), ["last"])
  }
})

test("declarations say which instances a call disposes of", () => {
  const types = readFileSync(output.types, "utf8")
  assert.match(
    types,
    /\* Return the text\.\n\s+\* Disposes of this instance\.\n.*\n.*\n {2}finish\(limit\?: number\): string\[\]\n/,
  )
  assert.match(types, /\* Disposes of \$handle\.\n {3}\*\/\n {2}redeem\(\$handle: Ticket\): string/)
  assert.match(
    types,
    /\* Join up to three drafts\.\n \* Disposes of first\.\n \* Disposes of second\.\n \*\//,
  )
  assert.match(
    types,
    /function combine\(first: Draft, second\?: Draft \| null, third\?: Draft \| null\): Draft\n/,
  )
  assert.match(types, /\* Disposes of ticket\.\n \*\/\nexport declare function exchange\(/)
})

test("a receiver that JavaScript still needs cannot move", () => {
  const keep = "Remove `move` from the receiver. JavaScript still needs it after this call."
  for (const [declaration, expected] of [
    ["/// @js get\npub fn Draft.size(move draft: Draft) -> u32 { 1 }", keep],
    ["/// @js set name=size\npub fn Draft.resize(move draft: Draft, size: u32) { }", keep],
    ["/// @js iterator\npub fn Draft.step(move draft: Draft) -> Option<u32> { .None }", keep],
    ["/// @js this\npub fn Draft.add(move draft: Draft) { }", keep],
    [
      "pub fn Draft.add(move mut draft: Draft) { }",
      "Use `move` or `mut` on a parameter, never both.",
    ],
    ["pub fn read(move mut draft: Draft) { }", "Use `move` or `mut` on a parameter, never both."],
  ])
    assert.throws(
      () =>
        parseModule(
          `namespace bad\npub struct Draft { priv n: u32 }\npub fn Draft.new() -> Draft { }\n${declaration}`,
        ),
      ({ message }) => message.replace(/^entry\.blood:[45]:\d+: /, "") === expected,
      declaration,
    )
})
