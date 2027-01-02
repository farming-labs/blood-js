import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { getEventListeners, once } from "node:events"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { setImmediate as turn, setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { createReadableStream } from "@farming-labs/blood-js/streams"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-queue-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const example = new URL("../examples/grep.blood", import.meta.url)
const entry = join(dir, "queue.blood")
const source =
  "/// @js camelCase\n" +
  readFileSync(example, "utf8") +
  `
/// @js async queue
pub fn count(to: u32, next: u32 -> ()) -> u32 { for i in 0u32..to { next(i) }; to }
/// @js await queue
pub fn visit(to: u32, next: u32 -> ()) -> u32 { for i in 0u32..to { next(i) }; to }
/// @js await queue
pub fn visit_all(to: u32, next: u32 -> () fails E) -> u32 fails E { for i in 0u32..to { next(i)? }; to }

/// Write the file behind the calls.
/// @js async queue
pub fn leave(path: str, next: u32 -> ()) needs { std.sys.Fs } fails { std.sys.IoError } {
    next(1)
    next(2)
    std.sys.Fs.write(path, [1u8])?
}
/// Add one byte to the file after each call.
/// @js async queue
pub fn flood(path: str, to: u32, bytes: [u8], next: [u8] -> ()) needs { std.sys.Fs } fails { std.sys.IoError } {
    let file = std.sys.Fs.open(path, .Append)?
    defer std.sys.Fs.close_quiet(move file)
    for _ in 0u32..to {
        next(bytes)
        std.sys.Fs.write_all(file, [1u8])?
    }
}
/// @js await queue
pub fn flood_slowly(path: str, to: u32, bytes: [u8], next: [u8] -> ()) needs { std.sys.Fs } fails { std.sys.IoError } {
    let file = std.sys.Fs.open(path, .Append)?
    defer std.sys.Fs.close_quiet(move file)
    for _ in 0u32..to {
        next(bytes)
        std.sys.Fs.write_all(file, [1u8])?
    }
}

pub enum Step { Started, Read { path: str, bytes: u64 }, Failed(str) }
pub enum Level { Low, High }
pub struct Report { pub id: u64, pub level: Level, pub tags: Vec<str>, pub step: Step, pub parent: Option<str> }
/// @js async queue
pub fn kinds(
    numbers: (u32, f64, bool, i64) -> (), texts: (str, str) -> (), rows: ([f64], [u8], [i32]) -> (),
    reports: Report -> (), lists: Vec<Option<Vec<str>>> -> (), none: () -> (), level: Level -> (),
) {
    let row: Vec<f64> = []
    for i in 0u32..3 {
        numbers(i, 0.5 + i.to_f64(), i == 1, 9007199254740993 + i.to_i64())
        texts("row $i", if i == 1 { "" } else { "ሰላም" })
        row.push(i.to_f64())
        rows(row, [7u8, i.to_u8()], [])
        let step: Step = if i == 0 { .Started } else if i == 1 { .Read { path: "a", bytes: 5 } } else { .Failed("b") }
        reports(Report { id: i.to_u64(), level: .High, tags: ["x", "$i"], step, parent: .None })
        lists([.Some(["$i"]), .None])
        none()
        level(if i == 2 { .High } else { .Low })
        // The copies in the queue do not change with the value.
        row[0] = 100.0
    }
}
/// A call with an answer waits behind the others.
/// @js async queue
pub fn ask(to: u32, next: u32 -> (), more: u32 -> bool, name: u32 -> Result<str, str>) -> Vec<str> {
    let names: Vec<str> = []
    for i in 0u32..to {
        next(i)
        next(i + 100)
        if !more(i) { break }
        match name(i) { .Ok(text) => names.push(text), .Err(problem) => names.push("no $problem") }
    }
    names
}
/// Write down what a callback answers behind a call in the queue.
/// @js async queue
pub fn note(path: str, next: u32 -> (), name: u32 -> Result<str, str>) needs { std.sys.Fs } fails { std.sys.IoError } {
    let file = std.sys.Fs.open(path, .Append)?
    defer std.sys.Fs.close_quiet(move file)
    next(0)
    match name(0) {
        .Ok(text) => std.sys.Fs.write_all(file, text)?,
        .Err(problem) => std.sys.Fs.write_all(file, problem)?,
    }
}

/// @js portable
pub struct Tally { priv sum: u32, priv left: u32 }
pub fn Tally.new() -> Tally { Tally { sum: 0, left: 0 } }
/// @js get
pub fn Tally.sum(tally: Tally) -> u32 { tally.sum }
/// @js get
pub fn Tally.left(tally: Tally) -> u32 { tally.left }
/// @js async queue
pub fn Tally.add(mut tally: Tally, to: u32, next: u32 -> () fails E) fails E {
    defer tally.left += 1
    for i in 0u32..to { tally.sum += i; next(tally.sum)? }
}
/// @js async queue
pub fn Tally.add_all(mut tally: Tally, to: u32, next: u32 -> ()) {
    for i in 0u32..to { tally.sum += i; next(tally.sum) }
}
`
const range = (to) => Array.from({ length: to }, (_, i) => i)
const cancelled = { name: "AbortError", code: "ERR_BLOOD_CANCELLED" }
// Blocks the thread, so that nothing but Blood can make progress.
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
// The size of a file that Blood has stopped writing, or is at least this far with.
function progress(path, least = 0) {
  let size = -1
  for (let i = 0; i < 100; i++) {
    const now = statSync(path).size
    if (now === size && now >= least) break
    size = now
    pause(150)
  }
  return size
}
async function until(done) {
  while (!done()) await turn()
}

let output, api
before(() => {
  writeFileSync(entry, source)
  output = build({ entry, outDir: join(dir, "native"), release: true })
  api = require(output.binary)
})

test("Blood goes on while JavaScript answers, and the Promise waits for every call", async () => {
  const path = join(dir, "left")
  const seen = []
  await api.leave(path, (n) => {
    // Blood only writes this file if it does not wait here.
    for (let i = 0; i < 1000 && !existsSync(path); i++) pause(10)
    seen.push([n, existsSync(path)])
  })
  assert.deepEqual(seen, [
    [1, true],
    [2, true],
  ])
  for (const to of [0, 1, 2, 999, 30_000]) {
    const items = []
    assert.equal(await api.count(to, (i) => items.push(i)), to)
    assert.deepEqual(items, range(to))
  }
  const sums = await Promise.all(
    range(40).map(async (to) => {
      let sum = 0
      await api.count(to, (i) => (sum += i))
      return sum
    }),
  )
  assert.deepEqual(
    sums,
    range(40).map((to) => range(to).reduce((sum, i) => sum + i, 0)),
  )
})

test("each call has its own copy of every kind of argument", async () => {
  const calls = { numbers: [], texts: [], rows: [], reports: [], lists: [], none: [], level: [] }
  await api.kinds(
    ...Object.values(calls).map(
      (list) =>
        (...args) =>
          void list.push(args),
    ),
  )
  const report = { level: "High", parent: null }
  assert.deepEqual(calls, {
    numbers: [
      [0, 0.5, false, 9007199254740993n],
      [1, 1.5, true, 9007199254740994n],
      [2, 2.5, false, 9007199254740995n],
    ],
    texts: [
      ["row 0", "ሰላም"],
      ["row 1", ""],
      ["row 2", "ሰላም"],
    ],
    rows: [
      [Float64Array.of(0), Buffer.of(7, 0), new Int32Array()],
      [Float64Array.of(100, 1), Buffer.of(7, 1), new Int32Array()],
      [Float64Array.of(100, 1, 2), Buffer.of(7, 2), new Int32Array()],
    ],
    reports: [
      [{ id: 0n, ...report, tags: ["x", "0"], step: { tag: "Started" } }],
      [
        {
          id: 1n,
          ...report,
          tags: ["x", "1"],
          step: { tag: "Read", value: { path: "a", bytes: 5n } },
        },
      ],
      [{ id: 2n, ...report, tags: ["x", "2"], step: { tag: "Failed", value: "b" } }],
    ],
    lists: [[[["0"], null]], [[["1"], null]], [[["2"], null]]],
    none: [[], [], []],
    level: [["Low"], ["Low"], ["High"]],
  })
})

test("a call that needs an answer waits for those before it", async () => {
  const log = []
  const next = (i) => log.push(i)
  const more = (i) => {
    assert.equal(log.at(-1), i + 100)
    return i < 3
  }
  const name = (i) => {
    if (i === 1) throw new Error("name")
    return `n${i}`
  }
  assert.deepEqual(await api.ask(9, next, more, name), ["n0", "no name", "n2"])
  assert.deepEqual(log, [0, 100, 1, 101, 2, 102, 3, 103])
})

test("other events run between the calls", async () => {
  const log = []
  let timer = 0
  await api.count(20_000, (i) => {
    if (i === 0) setTimeout(() => (timer = log.length), 0)
    log.push(i)
    if (i < 3) queueMicrotask(() => log.push(-i - 1))
  })
  assert.deepEqual(log.slice(0, 7), [0, -1, 1, -2, 2, -3, 3])
  assert(timer > 0 && timer < 20_000, `The timer ran after ${timer} calls.`)
})

test("Blood waits for room when JavaScript falls behind", async () => {
  const bytes = Buffer.alloc(64 * 1024, 5)
  for (const [name, answer] of [
    ["flood", () => {}],
    ["floodSlowly", () => turn()],
  ]) {
    const path = join(dir, name)
    writeFileSync(path, "")
    let calls = 0
    await api[name](path, 200, bytes, (copy) => {
      if (calls++ === 0) {
        const size = progress(path, 9)
        assert(size > 8 && size < 32, `Blood made ${size} calls.`)
      }
      assert(copy.equals(bytes))
      return answer()
    })
    assert.equal(calls, 200)
    assert.equal(statSync(path).size, 200)
  }
  // A single call can be larger than the queue.
  const large = Buffer.alloc(3 << 20, 6)
  let sizes = 0
  await api.flood(join(dir, "flood"), 3, large, (copy) => (sizes += copy.length))
  assert.equal(sizes, 9 << 20)
})

test("an exception ends the queue and rejects the Promise", async () => {
  for (const reason of [new RangeError("No."), undefined, null, 42, { code: "E" }]) {
    for (const [name, to] of [
      ["count", 3],
      ["count", 50_000],
      ["visit", 50_000],
      ["visitAll", 50_000],
    ]) {
      let calls = 0
      await assert.rejects(
        api[name](to, () => {
          if (++calls === 2) throw reason
        }),
        (error) => Object.is(error, reason),
      )
      assert.equal(calls, 2)
    }
  }
  // Blood has no more calls to make after the last one.
  await assert.rejects(
    api.count(1, () => {
      throw new Error("last")
    }),
    { message: "last" },
  )
  let asked = false
  await assert.rejects(
    api.ask(
      1,
      () => {
        throw new Error("first")
      },
      () => (asked = true),
      () => "",
    ),
    { message: "first" },
  )
  assert.equal(asked, false)
  assert.equal(await api.count(2, () => {}), 2)
})

test("Blood learns why JavaScript no longer answers", async () => {
  const stop = new AbortController()
  for (const [name, next, text, failure] of [
    ["answered", () => {}, "Ada"],
    [
      "thrown",
      () => assert.fail("No."),
      "An earlier callback threw an exception.",
      { message: "No." },
    ],
    ["aborted", () => stop.abort(), "The call was aborted.", cancelled],
  ]) {
    const path = join(dir, name)
    writeFileSync(path, "")
    const job = api.note(path, next, () => "Ada", stop.signal)
    await (failure ? assert.rejects(job, failure) : job)
    await until(() => statSync(path).size)
    assert.equal(readFileSync(path, "utf8"), text)
  }
})

test("an instance stays usable if Blood can handle the failure", async () => {
  const { Tally } = api
  const tally = new Tally()
  const job = tally.add(4, () => {})
  assert.throws(() => tally.sum, { code: "ERR_BLOOD_BUSY" })
  await job
  assert.deepEqual([tally.sum, tally.left], [6, 1])
  const fail = () => {
    throw new Error("stop")
  }
  await assert.rejects(tally.add(100_000_000, fail), { message: "stop" })
  assert.equal(tally.left, 2)
  const { sum } = tally
  // Blood has finished before JavaScript throws.
  await assert.rejects(tally.addAll(1, fail), { message: "stop" })
  assert.equal(tally.sum, sum)
  tally.dispose()

  // Nothing in this method expects a failure, so Blood stops inside of it.
  const broken = new Tally()
  await assert.rejects(broken.addAll(90_000, fail), { message: "stop" })
  assert.throws(() => broken.sum, { code: "ERR_BLOOD_DISPOSED" })
})

test("an abort drops the rest of the queue", async () => {
  await assert.rejects(
    api.count(1, () => assert.fail(), AbortSignal.abort()),
    cancelled,
  )
  for (const name of ["count", "visit", "visitAll"]) {
    for (const stopAt of [1, 1500]) {
      const stop = new AbortController()
      let calls = 0
      await assert.rejects(
        api[name](
          4_000_000,
          () => {
            if (++calls === stopAt) stop.abort()
          },
          stop.signal,
        ),
        cancelled,
      )
      // Blood stops at its next call, and only then lets go of the signal.
      await until(() => !getEventListeners(stop.signal, "abort").length)
      assert.equal(calls, stopAt)
    }
  }
  // Blood waits for room in the queue while nothing else happens.
  const path = join(dir, "full")
  writeFileSync(path, "")
  const stop = new AbortController()
  const reply = Promise.withResolvers()
  const full = api.floodSlowly(path, 500, Buffer.alloc(64 * 1024), () => reply.promise, stop.signal)
  const checked = assert.rejects(full, cancelled)
  await until(() => statSync(path).size > 8)
  stop.abort()
  await checked
  reply.resolve()
  await turn()
  const size = progress(path)
  assert(size < 32, `Blood made ${size} calls.`)
  assert.equal(await api.visit(2, async () => {}), 2)
})

test("with await, each call also waits for the Promise of the one before", async () => {
  const log = []
  assert.equal(
    await api.visit(4, async (i) => {
      log.push(i)
      await sleep(3)
      log.push(-i)
    }),
    4,
  )
  assert.deepEqual(log, [0, -0, 1, -1, 2, -2, 3, -3])
  const reason = new Error("later")
  let calls = 0
  for (const name of ["visit", "visitAll"]) {
    calls = 0
    await assert.rejects(
      api[name](90_000, async () => {
        calls++
        await turn()
        if (calls === 2) throw reason
      }),
      (error) => error === reason,
    )
    assert.equal(calls, 2)
  }
  // Blood has finished long before the last Promise settles.
  const gate = Promise.withResolvers()
  const last = api.visit(1, () => gate.promise)
  let settled = false
  last.then(() => (settled = true))
  await sleep(50)
  assert.equal(settled, false)
  gate.resolve()
  assert.equal(await last, 1)
  const cycle = api.visit(2, () => cycle)
  await assert.rejects(cycle, { code: "ERR_BLOOD_CALLBACK_CYCLE" })
})

test("a stream reads ahead of its consumer", async () => {
  const path = join(dir, "ahead")
  writeFileSync(path, "")
  const bytes = Buffer.alloc(64 * 1024, 7)
  const open = (to) =>
    createReadableStream({ produce: api.floodSlowly.bind(null, path, to, bytes) })
  const reader = open(300).getReader()
  assert(bytes.equals((await reader.read()).value))
  const size = progress(path, 9)
  assert(size > 8 && size < 32, `Blood made ${size} calls.`)
  await reader.cancel()
  assert(progress(path) < 32)
  assert.equal((await Array.fromAsync(open(40))).length, 40)
})

test("calls can wait for other work in a pool of one thread", () => {
  const program = `
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFile } from "node:fs/promises"
const api = createRequire(import.meta.url)(process.argv[1])
const sizes = await Promise.all(Array.from({ length: 6 }, async (_, i) => {
  let size = 0
  await api.visit(20, async (n) => {
    size += (await readFile(process.argv[2])).length > 0 ? n : 0
    await api.count(3, (k) => { size += k })
  })
  return size
}))
assert.deepEqual(sizes, Array(6).fill(190 + 60))
`
  execFileSync(process.execPath, ["--input-type=module", "-e", program, output.binary, entry], {
    env: { ...process.env, UV_THREADPOOL_SIZE: "1" },
    timeout: 30_000,
  })
})

test("a thread can end with calls in the queue", async () => {
  for (const [code, status] of [
    ["api.count(1e7, (i) => { if (i === 5) parentPort.postMessage('ready') })", 1],
    ["api.visit(1e7, (i) => { if (i === 5) parentPort.postMessage('ready') })", 1],
    ["api.visit(9, () => { parentPort.postMessage('ready'); return new Promise(() => {}) })", 1],
    ["api.count(1e7, (i) => { if (i === 5) process.exit(3) })", 3],
    ["api.visit(1e7, (i) => { if (i === 5) process.exit(3) })", 3],
    ["api.visit(9, async (i) => { await null; if (i === 5) process.exit(3) })", 3],
  ]) {
    const worker = new Worker(
      `const { parentPort, workerData } = require("node:worker_threads")
const api = require(workerData)
${code}`,
      { eval: true, workerData: output.binary },
    )
    worker.on("message", () => worker.terminate())
    assert.deepEqual(await once(worker, "exit"), [status], code)
  }
  assert.equal(await api.count(3, () => {}), 3)
})

test("the example reports each match and closes its file", async () => {
  const { grep } = await import(pathToFileURL(output.esm))
  const path = join(dir, "text.txt")
  writeFileSync(path, "a one\nb\na two\n")
  const found = []
  assert.equal(await grep(path, "a ", (match) => found.push(match)), 3)
  assert.deepEqual(found, [
    { line: 1, text: "a one" },
    { line: 3, text: "a two" },
  ])
  await assert.rejects(
    grep(path, "a", () => {
      throw new RangeError("enough")
    }),
    { message: "enough" },
  )
  await assert.rejects(
    grep(join(dir, "none"), "a", () => {}),
    { code: "ENOENT" },
  )
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `import { grep } from ${JSON.stringify(example.href)}
let n = 0
if ((await grep(${JSON.stringify(path)}, "a", () => { n++ })) !== 3 || n !== 2) process.exit(1)`,
  ])
})

test("declarations allow a Promise only where JavaScript waits for it", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { type Match, Tally, ask, count, grep, visit } from "./native/index.js"
const n: Promise<number> = count(2, (i: number) => {})
const m: Promise<number> = visit(2, async (i) => { const k: number = i })
const lines: Promise<number> = grep("a", "b", (match: Match) => console.log(match.line, match.text), new AbortController().signal)
const done: Promise<void> = new Tally().add(3, (sum) => { sum.toFixed() })
const names: Promise<string[]> = ask(1, () => {}, (i) => i > 1, String)
// @ts-expect-error A reply is a boolean.
ask(1, () => {}, (i) => i, String)
// @ts-expect-error The callback gets a number.
count(2, (text: string) => {})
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
      "es2022",
      "consumer.mts",
    ],
    { cwd: dir },
  )
})

test("the word needs an asynchronous function with a callback that returns nothing", () => {
  const message =
    "Use `@js async queue` or `@js await queue` on a function with a callback that returns nothing, such as `progress: u32 -> ()`. Blood waits for any other answer."
  for (const text of [
    "/// @js queue\npub fn f(next: u32 -> ()) { }",
    "/// @js async queue\npub fn f(n: u32) { }",
    "/// @js await queue\npub fn f(next: u32 -> u32) { }",
    "/// @js async queue\npub fn f(next: u32 -> Result<(), str>) { }",
  ])
    assert.throws(
      () => parseModule(`namespace bad\n${text}`),
      (error) => error instanceof SyntaxError && error.message === `entry.blood:3:8: ${message}`,
      text,
    )
  assert.throws(() => parseModule("namespace bad\n/// @js async queue queue\npub fn f() { }"), {
    message: /Specify each setting once/,
  })
  assert.throws(() => buildWasm({ entry, outDir: join(dir, "web") }), { code: "ERR_BLOOD_ASYNC" })
})
