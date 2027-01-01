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

const dir = mkdtempSync(join(tmpdir(), "blood-js-instance-results-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source = `namespace lexer

/// A word and its place in the text.
pub struct Word { priv text: str, priv at: u32 }
pub fn Word.new(text: str, at: u32) -> Word { Word { text: text.clone(), at } }
/// @js get
pub fn Word.text(word: Word) -> str { word.text.clone() }
/// @js get
pub fn Word.at(word: Word) -> u32 { word.at }
pub fn Word.move_to(mut word: Word, at: u32) { word.at = at }
pub fn Word.halves(word: Word) -> (Word, Word) {
    let parts = std.text.split(word.text, "-")
    (Word.new(parts[0], word.at), Word.new(parts[1], word.at))
}

/// @js class
pub struct Phrase { priv text: str }
pub fn Phrase.words(phrase: Phrase) -> Vec<Word> { words(phrase.text) }

/// @js external name=Ticket
pub struct RawTicket { priv number: u32 }
pub fn RawTicket.read(ticket: RawTicket) -> u32 { ticket.number }

/// Visits each word with its position.
pub struct Reader { priv rest: Vec<Word>, priv at: u64 }
pub fn Reader.new(text: str) -> Reader { Reader { rest: words(text), at: 0u64 } }
/// @js iterator
pub fn Reader.next(mut reader: Reader) -> Option<(u64, Option<Word>)> {
    if reader.at == reader.rest.len() { return .None }
    let known = reader.rest[reader.at]
    reader.at += 1u64
    if known.text == "" { return .Some((reader.at, .None)) }
    .Some((reader.at, .Some(Word.new(known.text, known.at))))
}

pub struct Match { pub name: str, pub word: Word, pub next: Option<Word>, pub all: Vec<Word>, pub count: u32 }
pub enum Node { Empty, One(Word), Named { id: u32, word: Word }, Many(Vec<Word>), Plain(str) }
/// @js union
pub enum Found { Missing, Text(str), Item(Word) }

pub fn words(text: str) -> Vec<Word> {
    let out = Vec.new<Word>()
    let at = 0u32
    if text == "" { return out }
    for part in std.text.split(text, " ") {
        out.push(Word.new(part, at))
        at += 1u32
    }
    out
}
pub fn sparse(text: str) -> Vec<Option<Word>> {
    let out = Vec.new<Option<Word>>()
    for word in move words(text) {
        if word.text == "-" { out.push(.None) } else { out.push(.Some(move word)) }
    }
    out
}
pub fn maybe(text: str) -> Option<Vec<Word>> { if text == "" { .None } else { .Some(words(text)) } }
pub fn checked(text: str) -> Result<Vec<Word>, str> {
    if text == "" { .Err("Pass a text.") } else { .Ok(words(text)) }
}
pub fn lines(texts: Vec<str>) -> Vec<Vec<Word>> {
    let out = Vec.new<Vec<Word>>()
    for text in texts { out.push(words(text)) }
    out
}
pub fn both(text: str) -> (Word, Phrase, str) {
    (Word.new(text, 1u32), Phrase { text: text.clone() }, text.clone())
}
pub fn pairs(text: str) -> Vec<(u32, Word, Phrase)> {
    let out = Vec.new<(u32, Word, Phrase)>()
    for word in move words(text) {
        let phrase = Phrase { text: "\${word.text} \${word.text}" }
        out.push((word.at, move word, move phrase))
    }
    out
}
pub fn find(text: str, name: str) -> Option<Match> {
    let all = words(text)
    for i in 0u64..all.len() {
        if all[i].text != name { continue }
        let next: Option<Word> = .None
        if i + 1u64 < all.len() { next = .Some(Word.new(all[i + 1u64].text, all[i + 1u64].at)) }
        let word = Word.new(name, all[i].at)
        let count = all.len().to_u32()
        return .Some(Match { name: name.clone(), word: move word, next: move next, all: move all, count })
    }
    .None
}
pub fn matches(text: str, names: Vec<str>) -> Vec<Match> {
    let out = Vec.new<Match>()
    for name in names { if move find(text, name) is .Some(found) { out.push(move found) } }
    out
}
pub fn index(text: str) -> Map<str, Word> {
    let out = std.Map.new<str, Word>()
    for word in move words(text) { out.insert(word.text.clone(), move word) }
    out
}
pub fn sorted(text: str) -> std.BTreeMap<str, (Word, bool)> {
    let out = std.BTreeMap.new<str, (Word, bool)>()
    for word in move words(text) { out.insert(word.text.clone(), (move word, true)) }
    out
}
pub fn node(kind: u32, text: str) -> Node {
    match kind {
        0 => .Empty,
        1 => .One(Word.new(text, 1u32)),
        2 => .Named { id: 2u32, word: Word.new(text, 2u32) },
        3 => .Many(words(text)),
        _ => .Plain(text.clone()),
    }
}
pub fn nodes(text: str) -> Vec<Node> {
    let out = Vec.new<Node>()
    for kind in [0u32, 1u32, 2u32, 3u32, 4u32] { out.push(node(kind, text)) }
    out
}
pub fn lookup(text: str) -> Found {
    if text == "" { return .Missing }
    if text == "text" { .Text("text") } else { .Item(Word.new(text, 9u32)) }
}
pub fn lookups(texts: Vec<str>) -> Vec<Found> {
    let out = Vec.new<Found>()
    for text in texts { out.push(lookup(text)) }
    out
}
pub fn tickets(count: u32) -> Vec<RawTicket> {
    let out = Vec.new<RawTicket>()
    for number in 0u32..count { out.push(RawTicket { number }) }
    out
}
pub fn choose(text: str, keep: str -> bool) -> Vec<Word> {
    let out = Vec.new<Word>()
    for word in move words(text) { if keep(word.text) { out.push(move word) } }
    out
}
/// @js types=i32 name=numbers
/// @js types=str name=labels
pub fn show_all<T: Show>(values: Vec<T>) -> Vec<Word> {
    let out = Vec.new<Word>()
    for value in values { out.push(Word.new("$value", 0u32)) }
    out
}

/// @js portable
pub struct Job { priv size: u32 }
pub fn Job.new(size: u32) -> Job { Job { size } }
/// @js get
pub fn Job.size(job: Job) -> u32 { job.size }
pub struct Plan { pub first: Job, pub rest: Vec<Job>, pub last: Option<Job> }
/// @js async
pub fn plan(sizes: Vec<u32>) -> Result<Plan, str> {
    if sizes.is_empty() { return .Err("Pass a size.") }
    let rest = Vec.new<Job>()
    for size in sizes { rest.push(Job { size }) }
    let last: Option<Job> = if sizes.len() > 1u64 { rest.try_pop() } else { .None }
    .Ok(Plan { first: Job { size: sizes[0] }, rest: move rest, last: move last })
}
/// @js async
pub fn Job.split(mut job: Job) -> (Job, Job) {
    job.size /= 2u32
    (Job { size: job.size }, Job { size: job.size + 1u32 })
}
/// @js await
pub fn ask(sizes: () -> Vec<u32>) -> Vec<Job> {
    let out = Vec.new<Job>()
    for size in sizes() { out.push(Job { size }) }
    out
}
/// @js portable
pub struct Countdown { priv left: u32 }
pub fn Countdown.new(left: u32) -> Countdown { Countdown { left } }
/// @js async iterator
pub fn Countdown.next(mut count: Countdown) -> Option<Vec<Job>> {
    if count.left == 0u32 { return .None }
    count.left -= 1u32
    let out = Vec.new<Job>()
    for size in 0u32..count.left { out.push(Job { size }) }
    .Some(move out)
}
`
const entry = join(dir, "lexer.blood")
const webEntry = join(dir, "sync.blood")
writeFileSync(entry, source)
writeFileSync(
  webEntry,
  source.replace(/^\/\/\/ @js (async|await)\n/gm, "").replace("async iterator", "iterator"),
)
let native, web, output, instantiate
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  const lib = await import(pathToFileURL(wasm.esm))
  instantiate = () => lib.instantiate(readFileSync(wasm.binary))
  web = await instantiate()
})

// Describe instances by their state, so that a whole result can be compared.
function show(api, value) {
  if (value instanceof api.Word) return `${value.text}@${value.at}`
  if (value instanceof api.Phrase) return `phrase of ${value.words().length}`
  if (value instanceof api.Job) return `job ${value.size}`
  if (Array.isArray(value)) return value.map((item) => show(api, item))
  if (value && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, show(api, item)]))
  return value
}

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " returns instances in every kind of value", () => {
    const m = api()
    const all = ["a@0", "b@1", "c@2"]
    const cases = [
      [m.words("a b c"), all],
      [m.words(""), []],
      [m.sparse("a - b"), ["a@0", null, "b@2"]],
      [m.maybe(""), null],
      [m.maybe("a b c"), all],
      [m.checked("ሰላም \0"), ["ሰላም@0", "\0@1"]],
      [m.lines(["a b", "", "c"]), [["a@0", "b@1"], [], ["c@0"]]],
      [m.both("a b"), ["a b@1", "phrase of 2", "a b"]],
      [
        m.pairs("a b"),
        [
          [0, "a@0", "phrase of 2"],
          [1, "b@1", "phrase of 2"],
        ],
      ],
      [m.find("a b c", "b"), { name: "b", word: "b@1", next: "c@2", all, count: 3 }],
      [m.find("a b c", "c"), { name: "c", word: "c@2", next: null, all, count: 3 }],
      [m.find("a b c", "d"), null],
      [
        m.matches("a b c", ["c", "d", "a"]),
        [
          { name: "c", word: "c@2", next: null, all, count: 3 },
          { name: "a", word: "a@0", next: "b@1", all, count: 3 },
        ],
      ],
      [m.index("z a z"), { z: "z@2", a: "a@1" }],
      [
        m.sorted("z __proto__ a"),
        JSON.parse('{"__proto__":["__proto__@1",true],"a":["a@2",true],"z":["z@0",true]}'),
      ],
      [m.node(0, "a"), { tag: "Empty" }],
      [m.node(1, "a"), { tag: "One", value: "a@1" }],
      [
        m.nodes("a b"),
        [
          { tag: "Empty" },
          { tag: "One", value: "a b@1" },
          { tag: "Named", value: { id: 2, word: "a b@2" } },
          { tag: "Many", value: ["a@0", "b@1"] },
          { tag: "Plain", value: "a b" },
        ],
      ],
      [m.lookup("a"), "a@9"],
      [m.lookups(["", "text", "a"]), [null, "text", "a@9"]],
      [m.choose("a b c", (text) => text !== "b"), ["a@0", "c@2"]],
      [m.numbers(Int32Array.of(4, 2)), ["4@0", "2@0"]],
      [m.labels(["x"]), ["x@0"]],
      [new m.Word("left-right", 3).halves(), ["left@3", "right@3"]],
      [m.both("a b c")[1].words(), all],
      [
        [...new m.Reader("a  b")],
        [
          [1n, "a@0"],
          [2n, null],
          [3n, "b@2"],
        ],
      ],
      [m.tickets(3).map((ticket) => m.Ticket.read(ticket)), [0, 1, 2]],
    ]
    for (const [actual, expected] of cases) assert.deepEqual(show(m, actual), expected)
  })

  test(runtime + " gives every instance in a result its own state", () => {
    const { Word, Phrase, Ticket, checked, find, index, tickets } = api()
    const found = find("a b c", "b")
    assert.ok([found.word, found.next, ...found.all].every((word) => word instanceof Word))
    assert.equal(new Set([found.word, found.next, ...found.all]).size, 5)
    found.word.move_to(7)
    found.all[1].dispose()
    assert.deepEqual([found.word.at, found.all[0].at, found.next.at], [7, 0, 2])
    assert.throws(() => found.all[1].at, { code: "ERR_BLOOD_DISPOSED" })
    const { a, b } = index("a b")
    a.dispose()
    assert.equal(b.text, "b")
    const [first, second] = tickets(2)
    Ticket.dispose(first)
    assert.throws(() => Ticket.read(first), { code: "ERR_BLOOD_DISPOSED" })
    assert.equal(Ticket.read(second), 1)
    assert.throws(() => checked(""), { code: "ERR_BLOOD_RESULT", message: "Pass a text." })
    assert.throws(() => new Phrase("a"), { code: "ERR_BLOOD_CONSTRUCTOR" })
  })

  test(runtime + " returns more instances at once than Blood has handles", () => {
    const { words } = api()
    const all = words("word ".repeat(70_000).trimEnd())
    assert.equal(all.length, 70_000)
    for (const [i, word] of all.entries()) assert.equal(word.at, i)
    for (const word of all) word.dispose()
    assert.equal(words("a")[0].text, "a")
  })
}

test("an abandoned callback returns no instances", async () => {
  const cause = new Error("stop")
  const stop = (text) => {
    if (text === "c") throw cause
    return true
  }
  assert.throws(
    () => native.choose("a b c", stop),
    (error) => error === cause,
  )
  assert.deepEqual(show(native, native.choose("a b", stop)), ["a@0", "b@1"])
  const closed = await instantiate()
  const [word] = closed.words("a")
  assert.throws(
    () => closed.choose("a b c", stop),
    (error) => error === cause,
  )
  assert.throws(() => word.text, { code: "ERR_BLOOD_CLOSED" })
})

test("a worker returns values with instances of portable classes", async () => {
  const { Countdown, Job, ask, plan } = native
  assert.deepEqual(show(native, await plan(Uint32Array.of(1, 2, 3))), {
    first: "job 1",
    rest: ["job 1", "job 2"],
    last: "job 3",
  })
  assert.deepEqual(show(native, await plan(Uint32Array.of(4))), {
    first: "job 4",
    rest: ["job 4"],
    last: null,
  })
  await assert.rejects(plan(Uint32Array.of()), {
    code: "ERR_BLOOD_RESULT",
    message: "Pass a size.",
  })
  const job = new Job(9)
  const halves = job.split()
  assert.throws(() => job.size, { code: "ERR_BLOOD_BUSY" })
  assert.deepEqual(show(native, await halves), ["job 4", "job 5"])
  assert.deepEqual(show(native, await ask(async () => Uint32Array.of(7, 8))), ["job 7", "job 8"])
  await assert.rejects(
    ask(() => Promise.reject(new Error("no sizes"))),
    { message: "no sizes" },
  )
  const steps = []
  for await (const jobs of new Countdown(3)) steps.push(show(native, jobs))
  assert.deepEqual(steps, [["job 0", "job 1"], ["job 0"], []])
  const controller = new AbortController()
  const aborted = Array.from({ length: 16 }, () => plan(Uint32Array.of(1, 2, 3), controller.signal))
  controller.abort()
  for (const call of aborted) await assert.rejects(call, { code: "ERR_BLOOD_CANCELLED" })
  const calls = Array.from({ length: 64 }, (_, size) => plan(Uint32Array.of(size, size + 1)))
  for (const [size, { first, rest, last }] of (await Promise.all(calls)).entries())
    assert.deepEqual([first.size, rest[0].size, last.size], [size, size, size + 1])
})

test("threads can end while they hold or wait for instances in a result", async () => {
  const exits = Array.from({ length: 3 }, () =>
    once(
      new Worker(
        `const assert = require("node:assert/strict")
        const api = require(require("node:worker_threads").workerData)
        const words = api.words("a b c")
        for (let i = 0; i < 64; i++) api.find("a b c", "b").word.dispose()
        api.plan(Uint32Array.of(1, 2, 3)).then(({ rest }) => {
          assert.ok(rest[1] instanceof api.Job)
          assert.equal(words[2].text, "c")
          api.plan(Uint32Array.of(4, 5, 6))
          process.exit(7)
        })`,
        { eval: true, workerData: output.binary },
      ),
      "exit",
    ),
  )
  assert.deepEqual(await Promise.all(exits), [[7], [7], [7]])
})

test("loaders and source imports share the classes of a result", async () => {
  const lib = await import(pathToFileURL(output.esm))
  assert.ok(lib.words("a")[0] instanceof native.Word)
  assert.ok(require(output.cjs).find("a", "a").word instanceof native.Word)
  const code = `
    import assert from "node:assert/strict"
    import { Word, find, words } from ${JSON.stringify(pathToFileURL(entry).href)}
    const all = words("a b")
    assert.ok(all.every((word) => word instanceof Word))
    const { next } = find("a b", "a")
    for (let i = 0; i < 20; i++) { words("lost"); gc(); await new Promise(setImmediate) }
    assert.deepEqual([all[1].text, next.text], ["b", "b"])
  `
  const register = ["--expose-gc", "--import", "@farming-labs/blood-js/register"]
  execFileSync(process.execPath, [...register, "--input-type=module", "-e", code])
})

test("declarations name the classes inside each result", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Countdown, Job, Phrase, Ticket, Word, both, find, index, lookup, maybe, node, plan, sorted, sparse, tickets, words, type Found, type Match, type Plan } from "./native/index.js"
import { instantiate, type Match as WebMatch } from "./web/index.js"
const all: Word[] = words("a")
const some: (Word | null)[] = sparse("a")
const none: Word[] | null = maybe("")
const [word, phrase, text]: [Word, Phrase, string] = both("a")
const inner: Word[] = phrase.words()
const match: Match | null = find("a", "a")
const next: Word | null | undefined = match?.next
const byName: { [key: string]: Word } = index("a")
const entry: [Word, boolean] | undefined = sorted("a").a
const item = node(1, "a")
if (item.tag === "One") { const one: Word = item.value }
if (item.tag === "Named") { const id: number = item.value.id; const named: Word = item.value.word }
const found: Found = lookup("a")
if (found instanceof Word) { const at: number = found.at } else { const other: string | null = found }
const ticket: Ticket = tickets(1)[0]!
const planned: Promise<Plan> = plan(Uint32Array.of(1), new AbortController().signal)
const rest: Job[] = (await planned).rest
const halves: Promise<[Job, Job]> = rest[0]!.split()
for await (const jobs of new Countdown(1)) { const job: Job | undefined = jobs[0] }
const web = await instantiate(new Uint8Array())
const remote: WebMatch | null = web.find("a", "a")
// @ts-expect-error A missing match is null.
find("a", "a").word
// @ts-expect-error A phrase is not a word.
const wrong: Word = both("a")[1]
// @ts-expect-error A ticket is opaque.
ticket.number
`,
  )
  const options = "--strict --noUncheckedIndexedAccess --noEmit --module nodenext --target esnext"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("unsupported places for an instance fail at the source line", () => {
  const classes = `namespace bad
pub struct Plain { priv n: i32 }
pub fn Plain.new() -> Plain { Plain { n: 1 } }
pub struct Row { pub plain: Plain, pub n: i32 }
/// @js union
pub enum Found { Missing, Item(Plain) }
`
  const parse = (declaration) => parseModule(classes + declaration, "bad.blood")
  const whole =
    "'Plain' is a class. Pass an instance as a parameter of its own, alone or in an Option. Only a result can contain instances."
  const inside = "'Row' contains an instance of 'Plain'. Use it only in a result."
  const portable =
    "Keep constructors and properties synchronous. Mark each class that a worker uses or returns with `@js portable`."
  for (const [declaration, line, message] of [
    ["pub fn f(rows: Vec<Plain>) { }", 7, whole],
    ["pub fn f(pair: (Plain, i32)) { }", 7, whole],
    ["pub fn f(row: Row) { }", 4, whole],
    ["pub fn f(row: Option<Row>) { }", 4, whole],
    ["pub fn f(found: Found) { }", 6, whole],
    ["pub fn g() -> Row { }\npub fn f(row: Row) { }", 8, inside],
    ["pub fn g() -> Row { }\npub fn f(run: Vec<Row> -> ()) { }", 8, inside],
    ["pub fn f(run: () -> Vec<Plain>) { }", 7, whole],
    ["pub struct C { priv n: i32 }\npub fn C.new(rows: Vec<Plain>) -> C { }", 8, whole],
    [
      "@derive(Show)\n/// @js error\npub enum Bad { Wrong(Plain) }\npub fn f() -> Result<i32, Bad> { }",
      9,
      whole,
    ],
    ["/// @js async\npub fn f() -> Vec<Plain> { }", 8, portable],
    ["/// @js async\npub fn f() -> Option<Row> { }", 8, portable],
    [
      "/// @js get\npub fn Plain.rows(plain: Plain) -> Vec<Row> { }",
      8,
      "Return a new instance from a method instead of a property.",
    ],
  ])
    assert.throws(
      () => parse(declaration),
      (error) => {
        assert.match(error.message, new RegExp(`^bad\\.blood:${line}:\\d+: `), declaration)
        assert.equal(error.message.replace(/^bad\.blood:\d+:\d+: /, ""), message)
        return true
      },
    )
  const file = join(dir, "pinned.blood")
  writeFileSync(file, classes + "pub fn rows() -> Vec<Row> { }")
  assert.throws(() => generateTypes({ entry: file, async: ["rows"] }), { code: "ERR_BLOOD_ASYNC" })
  assert.match(generateTypes({ entry: file }), /rows\(\): Row\[\]/)
})
