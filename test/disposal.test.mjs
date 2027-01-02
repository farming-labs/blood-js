import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { setTimeout } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-disposal-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const shared = `
/// @js error
@derive(Show)
pub enum Leak {
    /// Too much is left.
    Overflow { litres: u32 },
}

/// Holds water.
/// @js class
pub linear struct Tank { priv litres: u32, priv name: str }
pub fn Tank.new(litres: u32 = 1, name: str = "tank") -> Tank { Tank { litres, name: name.clone() } }
/// Empty the tank.
/// @js dispose
pub fn Tank.drain(move tank: Tank) fails { Leak } {
    let Tank { litres, name: _ } = move tank
    assert litres != 13
    if litres > 99 { fail .Overflow { litres: litres } }
}
/// @js get name=litres
pub fn Tank.read_litres(tank: Tank) -> u32 { tank.litres }
/// @js set name=litres
pub fn Tank.write_litres(mut tank: Tank, litres: u32) { tank.litres = litres }
pub fn Tank.fill(mut tank: Tank, litres: u32) -> u32 requires litres < 100 { tank.litres += litres; tank.litres }
pub fn Tank.pour(mut tank: Tank, mut other: Tank) { tank.litres += other.litres; other.litres = 0 }
pub fn Tank.join(mut tank: Tank, move other: Tank) requires tank.litres < 50 {
    let Tank { litres, name: _ } = move other
    tank.litres += litres
}
pub fn Tank.label(move tank: Tank) -> str { let Tank { litres, name } = move tank; "$name $litres" }
pub fn Tank.visit(tank: Tank, next: u32 -> u32) -> u32 { next(tank.litres) }
pub fn Tank.crash(tank: Tank) -> u32 { assert tank.litres == 1000; tank.litres }

/// Any of these can be the same tank.
pub fn total(a: Tank, b: Tank, c: Option<Tank> = .None) -> u32 {
    a.litres + b.litres + (if c is .Some(more) { more.litres } else { 0 })
}
pub fn empty(move tank: Option<Tank>, least: u32 = 0) -> u32 requires least < 9 {
    match move tank { .Some(full) => { let Tank { litres, name: _ } = move full; litres }, .None => least }
}
pub fn find(name: str) -> Option<Tank> { if name.len > 0 { .Some(Tank.new(3, name)) } else { .None } }
pub fn order(litres: u32) -> Result<Tank, str> { if litres > 0 { .Ok(Tank.new(litres)) } else { .Err("Order more.") } }
pub fn several(count: u32) -> Vec<Tank> {
    let tanks = Vec.new<Tank>()
    for i in 0u32..count { tanks.push(Tank.new(i)) }
    tanks
}
pub struct Site { pub main: Tank, pub spare: Option<Tank>, pub rows: Vec<(str, Tank)>, pub pair: (Tank, u32) }
pub fn build_site(litres: u32) -> Option<Site> {
    let rows = Vec.new<(str, Tank)>()
    rows.push(("a", Tank.new(litres + 2)))
    .Some(Site { main: Tank.new(litres), spare: .Some(Tank.new(litres + 1)), rows, pair: (Tank.new(litres + 3), 7) })
}
pub enum Change { Added(Tank), Swapped { old: Tank, size: (Tank, str) }, Nothing }
pub fn changes() -> Vec<Change> {
    let all = Vec.new<Change>()
    all.push(.Added(Tank.new(1)))
    all.push(.Swapped { old: Tank.new(2), size: (Tank.new(3), "big") })
    all.push(.Nothing)
    all
}

/// @js external
pub linear struct Key { priv id: u32 }
pub fn Key.new(id: u32) -> Key { Key { id } }
pub fn Key.read(key: Key) -> u32 { key.id }
/// @js dispose
pub fn Key.dispose(move key: Key) -> Result<(), str> {
    let Key { id } = move key
    if id == 0 { .Err("This key opens nothing.") } else { .Ok(()) }
}

// A struct that Blood could drop can have such a function too.
pub struct Draft { priv text: str }
pub fn Draft.new(text: str) -> Draft { Draft { text: text.clone() } }
pub fn Draft.read(draft: Draft) -> str { draft.text.clone() }
/// @js dispose
pub fn Draft.save(move draft: Draft) -> Result<(), str> { .Err("Cannot save $\{draft.text}.") }

pub linear struct Countdown { priv n: u32 }
pub fn Countdown.new(n: u32) -> Countdown { Countdown { n } }
/// @js iterator
pub fn Countdown.step(mut countdown: Countdown) -> Option<u32> {
    if countdown.n == 0 { return .None }
    countdown.n -= 1
    .Some(countdown.n)
}
/// @js dispose
pub fn Countdown.end(move countdown: Countdown) { let Countdown { n: _ } = move countdown }
`
// Each of these writes its name into a file when it ends, so the test can count them from outside.
const marks = `
/// @js portable
pub linear struct Mark { priv path: str, priv name: str }
pub fn Mark.new(path: str, name: str) -> Mark { Mark { path: path.clone(), name: name.clone() } }
pub fn Mark.read(mark: Mark) -> str { mark.name.clone() }
pub fn Mark.crash(mark: Mark) -> u32 { assert mark.name == "never"; 1 }
/// @js async
pub fn Mark.rename(mut mark: Mark, name: str) { mark.name = name.clone() }
/// @js async
pub fn Mark.take(move mark: Mark) -> str { let Mark { path: _, name } = move mark; name }
/// @js await
pub fn Mark.ask(mut mark: Mark, next: str -> str fails E) fails E { mark.name = next(mark.name)? }
/// @js async
pub fn many(path: str, count: u32) -> Vec<Mark> {
    let all = Vec.new<Mark>()
    for i in 0u32..count { all.push(Mark.new(path, "many-$i")) }
    all
}
// An aborted call gets an error for its name and still returns an instance.
/// @js await
pub fn prepare(path: str, next: () -> Result<str, str>) -> Mark {
    Mark.new(path, match next() { .Ok(name) => name, .Err(_) => "unwanted" })
}
/// @js dispose
pub fn Mark.end(move mark: Mark) needs { std.sys.Fs } fails { std.sys.IoError, std.Overflow } {
    let Mark { path, name } = move mark
    assert name != "trap"
    let file = std.sys.Fs.open(path, .Append)?
    defer std.sys.Fs.close_quiet(move file)
    std.sys.Fs.write_all(file, "$name\\n")?
}
`
const source = readFileSync(new URL("../examples/lines.blood", import.meta.url), "utf8")
const entry = join(dir, "disposal.blood")
const disposed = {
  code: "ERR_BLOOD_DISPOSED",
  message: "This instance is disposed. Create a new instance.",
}

let native, output, instantiate, web
before(async () => {
  writeFileSync(entry, source + shared + marks)
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, "namespace disposal\n" + shared)
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  const lib = await import(pathToFileURL(wasm.esm))
  instantiate = () => lib.instantiate(readFileSync(wasm.binary))
  web = await instantiate()
})

const journal = join(dir, "journal.txt")
writeFileSync(journal, "")
// Collects garbage until this many marks have ended, and a little longer to find any that end twice.
async function ended(count = 0) {
  setFlagsFromString("--expose-gc")
  const collect = runInNewContext("gc")
  const names = () => readFileSync(journal, "utf8").split("\n").slice(0, -1)
  for (let i = 0, more = 3; i < 200 && more; i++) {
    collect()
    await setTimeout(5)
    if (names().length >= count) more--
  }
  const found = names().sort()
  writeFileSync(journal, "")
  return found
}

test("dispose() runs the function of the class once and reports its failure", () => {
  for (const { Tank, Draft, Key } of [native, web]) {
    const tank = new Tank(5)
    assert.equal(tank.drain, undefined)
    assert.equal(tank.dispose(), undefined)
    assert.throws(() => tank.litres, disposed)
    assert.throws(() => tank.dispose(1), { code: "ERR_INVALID_ARG_COUNT" })
    tank.dispose()
    tank[Symbol.dispose]()

    for (const end of ["dispose", Symbol.dispose]) {
      const full = new Tank(120)
      assert.throws(
        () => full[end](),
        (error) => {
          assert.deepEqual({ ...error }, { code: "Overflow", value: { litres: 120 } })
          return error instanceof Error && /Overflow/.test(error.message)
        },
      )
      assert.throws(() => full.litres, disposed)
      full[end]()
    }

    const draft = new Draft("a")
    assert.equal(draft.read(), "a")
    const refused = { code: "ERR_BLOOD_RESULT", message: "Cannot save a." }
    assert.throws(() => draft.dispose(), refused)
    assert.throws(() => draft.read(), disposed)
    draft.dispose()

    const [key, none] = [Key(4), Key(0)]
    assert.equal(Key.read(key), 4)
    Key.dispose(key)
    Key.dispose(key)
    assert.throws(() => Key.read(key), disposed)
    assert.throws(() => Key.dispose(none), { message: "This key opens nothing." })
    Key.dispose(none)
    assert.throws(() => Key.dispose(), { code: "ERR_INVALID_ARG_COUNT" })
    assert.throws(() => Key.dispose(none, 1), { code: "ERR_INVALID_ARG_COUNT" })
    assert.throws(() => Key.dispose({}), { code: "ERR_BLOOD_RECEIVER" })
  }
})

test("calls lend, change and take over an instance that Blood cannot copy", () => {
  for (const { Tank, Countdown, empty, total } of [native, web]) {
    const [a, b] = [new Tank(5), new Tank(7, "b")]
    a.litres = 6
    assert.equal(a.fill(2), 8)
    assert.throws(() => a.fill(100), { code: "ERR_BLOOD_REQUIRES" })
    assert.equal(
      a.visit((n) => n * 2),
      16,
    )
    assert.deepEqual([total(a, b), total(a, a), total(a, b, a), total(a, a, a)], [15, 16, 23, 24])
    assert.equal(total(b, a, null), 15)
    a.pour(b)
    assert.deepEqual([a.litres, b.litres], [15, 0])
    assert.throws(() => a.pour(a), { code: "ERR_INVALID_ARG_TYPE" })

    b.litres = 4
    a.join(b)
    assert.equal(a.litres, 19)
    assert.throws(() => b.litres, disposed)
    a.litres = 50
    const c = new Tank(2, "c")
    for (const call of [() => a.join(c), () => empty(c, 9)])
      assert.throws(call, { code: "ERR_BLOOD_REQUIRES" })
    assert.equal(c.litres, 2)
    assert.equal(empty(c), 2)
    assert.throws(() => c.litres, disposed)
    assert.deepEqual([empty(null), empty(null, 4)], [0, 4])
    assert.equal(a.label(), "tank 50")
    a.dispose()

    const countdown = new Countdown(3)
    for (const n of countdown) if (n === 1) break
    assert.deepEqual([...countdown], [0])
    countdown.dispose()
    assert.throws(() => countdown.next(), disposed)

    // The instance stays with its call while JavaScript runs.
    const held = new Tank(1)
    const codes = []
    held.visit(() => {
      for (const call of [() => held.dispose(), () => held.litres])
        try {
          call()
        } catch ({ code, message }) {
          codes.push(code ?? message)
        }
      return 0
    })
    assert.deepEqual(codes, Array(2).fill("ERR_BLOOD_BUSY"))
    held.dispose()
  }
})

test("results give away instances that Blood cannot copy", () => {
  for (const { Tank, build_site, changes, find, order, several } of [native, web]) {
    const litres = (value) =>
      JSON.parse(JSON.stringify(value, (_, part) => (part instanceof Tank ? part.litres : part)))
    assert.equal(find("x").label(), "x 3")
    assert.equal(find(""), null)
    assert.equal(order(4).litres, 4)
    assert.throws(() => order(0), { message: "Order more." })
    const tanks = several(200)
    assert.deepEqual(litres(tanks), [...Array(200).keys()])
    for (const tank of tanks) if (tank.litres !== 13 && tank.litres < 100) tank.dispose()
    assert.equal(tanks[13].litres, 13)
    assert.throws(() => tanks[12].litres, disposed)
    assert.deepEqual(litres(build_site(1)), { main: 1, spare: 2, rows: [["a", 3]], pair: [4, 7] })
    assert.deepEqual(litres(changes()), [
      { tag: "Added", value: 1 },
      { tag: "Swapped", value: { old: 2, size: [3, "big"] } },
      { tag: "Nothing" },
    ])
    tanks[13].litres = 1
  }
})

test("a file stays open until its reader ends", () => {
  const { LineReader } = native
  const file = join(dir, "text.txt")
  writeFileSync(file, "first\nsecond\n\nlast")
  const reader = new LineReader(file)
  for (const line of reader) if (line === "second") break
  // The reader still has the old file.
  rmSync(file)
  assert.deepEqual([...reader], ["", "last"])
  reader.dispose()
  assert.throws(() => reader.next(), disposed)
  assert.throws(() => new LineReader(file), { code: "ENOENT", path: file })
  writeFileSync(file, Uint8Array.of(97, 10, 255, 10))
  const broken = new LineReader(file)
  assert.deepEqual(broken.next(), { value: "a", done: false })
  assert.throws(() => broken.next(), { code: "ERR_BLOOD_RESULT" })
  broken.dispose()
})

test("every instance ends once, whichever way it ends", async () => {
  const { Mark, many } = native
  const kept = []
  for (let round = 0; round < 3; round++) {
    const expected = []
    await (async () => {
      for (let i = 0; i < 400; i++) {
        const name = `${round}-${i}`
        const mark = new Mark(journal, name)
        assert.equal(mark.read(), name)
        if (i % 4 === 0) kept.push(mark)
        else if (i % 4 === 1) assert.equal(await mark.take(), name)
        else {
          if (i % 4 === 2) mark.dispose()
          expected.push(name)
        }
      }
      const made = await many(journal, 20)
      for (const mark of made) if (mark.read().endsWith("5")) mark.dispose()
      expected.push(...made.keys().map((i) => `many-${i}`))
    })()
    assert.deepEqual(await ended(expected.length), expected.sort())
  }
  const names = kept.map((mark) => mark.read())
  for (const mark of kept) mark.dispose()
  assert.deepEqual(await ended(names.length), names.sort())
})

test("a job keeps the instance that it uses", async () => {
  const { Mark, prepare } = native
  const mark = new Mark(journal, "a")
  const job = mark.rename("b")
  assert.throws(() => mark.dispose(), { code: "ERR_BLOOD_BUSY" })
  await job
  await assert.rejects(mark.take(AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  assert.equal(mark.read(), "b")
  await assert.rejects(
    mark.ask(() => Promise.reject(new Error("No name."))),
    { message: "No name." },
  )
  assert.equal(mark.read(), "b")
  mark.dispose()
  await assert.rejects(mark.rename("c"), disposed)
  assert.deepEqual(await ended(1), ["b"])

  // Nothing else refers to this instance while Blood waits for the name.
  const answer = Promise.withResolvers()
  const asked = new Mark(journal, "d").ask(() => answer.promise)
  assert.deepEqual(await ended(), [])
  answer.resolve("e")
  await asked
  assert.deepEqual(await ended(1), ["e"])

  const stop = new AbortController()
  const ask = () => {
    stop.abort()
    return "f"
  }
  await assert.rejects(prepare(journal, ask, stop.signal), { code: "ERR_BLOOD_CANCELLED" })
  assert.deepEqual(await ended(1), ["unwanted"])
  assert.equal(await (await prepare(journal, () => "f")).take(), "f")
  assert.deepEqual(await ended(), [])
})

// A disposed instance, one whose state is lost and some whose function fails do not stop the others.
const ending = `
const [binary, journal] = require("node:worker_threads").workerData ?? process.argv.slice(1)
const { Mark } = require(binary)
globalThis.kept = ["a", "trap", "b", "trap", "c"].map((name) => new Mark(journal, name))
kept.push(new Mark("/no/such/folder/journal.txt", "d"), new Mark(journal, "e"))
kept[0].dispose()
try { kept[2].crash() } catch {}
`

test("instances end with their thread", async () => {
  for (const [code, status] of [
    ["", 0],
    ["process.exit(3)", 3],
    ['throw new Error("stop")', 1],
    ["new Mark(journal, 'f').ask(() => new Promise(() => {}))", 1],
  ]) {
    const worker = new Worker(
      `${ending};${code};require("node:worker_threads").parentPort.postMessage("ready")`,
      { eval: true, workerData: [output.binary, journal] },
    )
    const errors = []
    worker.on("error", ({ message }) => errors.push(message))
    worker.on("message", () => code.includes("ask") && worker.terminate())
    assert.equal(await new Promise((resolve) => worker.on("exit", resolve)), status, code)
    assert.deepEqual(errors, code.startsWith("throw") ? ["stop"] : [])
    assert.deepEqual(await ended(), code.includes("ask") ? ["a", "c", "e", "f"] : ["a", "c", "e"])
  }
})

test("instances end with a process that has nothing left to do", async () => {
  const { status, stderr } = spawnSync(process.execPath, ["-e", ending, output.binary, journal], {
    encoding: "utf8",
  })
  assert.deepEqual({ status, stderr }, { status: 0, stderr: "" })
  assert.deepEqual(await ended(), ["a", "c", "e"])
})

test("a trap loses the state of its own instances", async () => {
  const trap = { code: "ERR_BLOOD_TRAP" }
  const { Tank } = native
  const [a, b, c] = [new Tank(1), new Tank(2), new Tank(13)]
  assert.throws(() => a.crash(), trap)
  assert.throws(() => a.litres, disposed)
  a.dispose()
  assert.throws(() => c.dispose(), trap)
  assert.throws(() => c.litres, disposed)
  c.dispose()
  assert.equal(b.litres, 2)
  b.dispose()

  // A trap closes a WebAssembly instance, also if the garbage collector meets it.
  const closed = { code: "ERR_BLOOD_CLOSED" }
  const first = await instantiate()
  const tank = new first.Tank(13)
  assert.throws(() => tank.dispose(), trap)
  assert.throws(() => new first.Tank(), closed)
  const second = await instantiate()
  ;(() => new second.Tank(13))()
  const open = () => {
    try {
      second.find("")
      return true
    } catch (error) {
      assert.equal(error.code, closed.code)
      return false
    }
  }
  for (let i = 0; i < 20 && open(); i++) await ended()
  assert.equal(open(), false)
})

test("declarations describe dispose() and hide the function behind it", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  assert.match(
    types,
    /\/\*\*\n {3}\* Close the file\.\n(?: {3}\*.*\n)* {3}\*\/\n {2}dispose\(\): void\n/,
  )
  assert.doesNotMatch(types, /drain|save\(|end\(/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Key, LineReader, Mark, Tank } from "./native/index.js"
import { instantiate } from "./web/index.js"
export function read(path: string): string[] {
  using reader = new LineReader(path)
  return [...reader]
}
const nothing: void = new Tank(1).dispose()
const key: Key = Key(1)
Key.dispose(key)
const name: Promise<string> = new Mark("journal.txt", "a").take()
const web = await instantiate(new Uint8Array())
using tank = web.find("a")
// @ts-expect-error JavaScript calls it \`dispose\`.
new Tank(1).drain()
// @ts-expect-error It takes nothing.
new Tank(1).dispose(1)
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
    { cwd: dir },
  )
})

test("the parser explains what a linear type needs", () => {
  const closing =
    "Use `/// @js dispose` alone, once in a class, such as above `pub fn Log.close(move log: Log)`. The function can fail, but it takes nothing else, returns nothing and has no `requires`."
  const taken =
    "Put `/// @js dispose` above this function, or rename it. Every class has a `dispose` method."
  const stuck =
    "Return 'Log' in a Vec instead. Blood cannot take a linear value out of a map, an array with a fixed length or a type that contains itself."
  const copied = (advice, name) => `${advice} JavaScript cannot copy the linear type '${name}'.`
  const log = "pub linear struct Log { priv n: u32 }\npub fn Log.new() -> Log { }\n"
  const close = "/// @js dispose\npub fn Log.close(move log: Log) { }\n"
  for (const [text, line, message] of [
    [
      log,
      2,
      "Put `/// @js dispose` above the function that ends a 'Log', such as `pub fn Log.close(move value: Log)`. Blood never drops a linear value on its own.",
    ],
    [log + close + close.replace("close", "end"), 7, closing],
    ...[
      ["(move log", "(log"],
      ["(move log", "(mut log"],
      ["log: Log", "log: Log, now: bool"],
      ["{ }", "-> u32 { 1 }"],
      ["{ }", "requires log.n > 0 { }"],
      ["dispose", "dispose name=end"],
      ["dispose", "async dispose"],
      ["Log.close", "close"],
    ].map(([from, to]) => [log + close.replace(from, to), 5, closing]),
    ["/// @js dispose\npub fn end() { }", 3, closing],
    [log + close.replace("/// @js dispose\n", "").replace("close", "dispose"), 4, taken],
    [
      "pub linear struct Log { pub n: u32 }\npub fn read(log: Log) { }",
      3,
      copied("Put `/// @js class` above this struct.", "Log"),
    ],
    [
      "pub linear enum Mode { On, Off }\npub fn read() -> Vec<Mode> { }",
      3,
      copied("Keep the value inside a class.", "Mode"),
    ],
    ...["Map<str, Log>", "std.BTreeMap<str, Log>", "Option<[Log; 2]>", "Tree"].map((type) => [
      `${log}${close}pub struct Tree { pub log: Log, pub next: Vec<Tree> }\npub fn read() -> ${type} { }`,
      7,
      stuck,
    ]),
  ])
    assert.throws(
      () => parseModule(`namespace bad\n${text}`),
      (error) =>
        error instanceof SyntaxError &&
        error.message.replace(/:\d+: /, ": ") === `entry.blood:${line}: ${message}`,
      text,
    )
  // The word is free for any other use.
  const { functions } = parseModule("namespace good\npub fn f(linear: u32) -> u32 { linear }")
  assert.equal(functions[0].params[0].name, "linear")
})
