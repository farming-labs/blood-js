import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { build, buildWasm } from "@farming-labs/blood-js"

// Blood has 65,535 handles for a process and 1,023 for a WebAssembly module.
const many = 70_000
const dir = mkdtempSync(join(tmpdir(), "blood-js-instance-counts-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const entry = join(dir, "crowd.blood")
const portable = `
/// @js portable
pub struct Task { priv total: u32 }
pub fn Task.new(total: u32) -> Task { Task { total } }
/// @js get
pub fn Task.total(task: Task) -> u32 { task.total }
/// @js async
pub fn Task.add(mut task: Task, amount: u32) -> u32 { task.total += amount; task.total }
/// @js async
pub fn Task.copied(task: Task) -> Task { Task { total: task.total } }
`
writeFileSync(
  entry,
  `namespace crowd

pub struct Word { priv text: str, priv line: u32 }
pub fn Word.new(text: str, line: u32) -> Word { Word { text: text.clone(), line } }
/// @js get
pub fn Word.line(word: Word) -> u32 { word.line }
/// @js get
pub fn Word.text(word: Word) -> str { word.text.clone() }
pub fn Word.move_to(mut word: Word, line: u32) { word.line = line }
pub fn Word.next(word: Word) -> Word { Word { text: word.text.clone(), line: word.line + 1u32 } }
pub fn Word.below(word: Word, other: Word) -> bool { word.line > other.line }
pub fn Word.check(word: Word, other: Word) -> u32 { assert word.line < other.line; other.line }
pub fn Word.visit(word: Word, run: u32 -> ()) -> str { run(word.line); word.text.clone() }

/// @js external
pub struct Key { priv number: u32 }
pub fn Key.new(number: u32) -> Key { Key { number } }
pub fn Key.read(key: Key) -> u32 { key.number }
`,
)
const list = (length, create) => Array.from({ length }, (_, i) => create(i))
const targets = {}
let binary
before(async () => {
  const web = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  const load = async () =>
    (await import(pathToFileURL(web.esm))).instantiate(readFileSync(web.binary))
  targets.web = await load()
  writeFileSync(entry, readFileSync(entry, "utf8") + portable)
  ;({ binary } = build({ entry, outDir: join(dir, "native"), release: true }))
  targets.native = createRequire(import.meta.url)(binary)
})

for (const target of ["native", "web"]) {
  test(`${target} keeps the state of many instances apart`, () => {
    const { Word } = targets[target]
    const words = list(many, (i) => new Word("word " + i, i))
    for (const [i, word] of words.entries()) if (i % 5 === 0) word.move_to(i + many)
    for (let i = 0; i < many; i += 3) words[i].dispose()
    // These use the storage of the disposed instances first.
    const later = list(many / 2, (i) => (i % 2 ? new Word("later " + i, i) : words[1].next()))
    for (const [i, word] of words.entries()) {
      if (i % 3 === 0) {
        assert.throws(() => word.line, { code: "ERR_BLOOD_DISPOSED" })
        word.dispose()
      } else {
        assert.equal(word.line, i % 5 ? i : i + many)
        assert.equal(word.text, "word " + i)
      }
    }
    for (const [i, word] of later.entries()) {
      assert.equal(word.text, i % 2 ? "later " + i : "word 1")
      assert.equal(word.line, i % 2 ? i : 2)
    }
    assert.equal(words[many - 2].below(words[1]), true)
    assert.equal(words[1].below(later.at(-1)), false)
    for (const word of [...words, ...later]) word.dispose()
    const last = new Word("last", 7)
    assert.equal(last.text, "last")
    assert.equal(last.line, 7)
    last.dispose()
  })

  test(`${target} creates instances faster than the garbage collector finds them`, () => {
    const { Word, Key } = targets[target]
    const kept = new Word("kept", 1)
    for (let i = 0; i < many; i++) new Word("lost", i)
    for (let i = 0; i < many; i++) Key(i)
    const keys = list(many, (i) => Key(i))
    for (const [i, key] of keys.entries()) assert.equal(Key.read(key), i)
    for (const key of keys) Key.dispose(key)
    assert.throws(() => Key.read(keys[0]), { code: "ERR_BLOOD_DISPOSED" })
    assert.equal(kept.next().text, "kept")
  })
}

test("a trap among many instances closes only those of its call", () => {
  const { Word } = targets.native
  const words = list(3000, (i) => new Word("word " + i, i))
  for (let i = 0; i < 3000; i += 300) {
    assert.equal(words[i].check(words[i + 1]), i + 1)
    assert.throws(() => words[i + 1].check(words[i]), { code: "ERR_BLOOD_TRAP" })
  }
  const later = list(100, (i) => new Word("later " + i, i))
  for (const [i, word] of words.entries()) {
    if (i % 300 < 2) assert.throws(() => word.line, { code: "ERR_BLOOD_DISPOSED" })
    else assert.equal(word.text, "word " + i)
  }
  for (const [i, word] of later.entries()) assert.equal(word.text, "later " + i)
})

test("a callback creates and closes instances while another one is in use", () => {
  const { Word } = targets.native
  const words = list(1000, (i) => new Word("word " + i, i))
  const outer = new Word("outer", 1)
  let inner
  const text = outer.visit((line) => {
    assert.equal(line, 1)
    for (const word of words) word.dispose()
    inner = list(5000, (i) => new Word("inner " + i, i))
    assert.throws(() => outer.line, { code: "ERR_BLOOD_BUSY" })
  })
  assert.equal(text, "outer")
  assert.equal(outer.text, "outer")
  for (const [i, word] of inner.entries()) assert.equal(word.text, "inner " + i)
})

test("workers and JavaScript use the instances of a portable class at the same time", async () => {
  const { Task } = targets.native
  const tasks = list(64, (i) => new Task(i))
  const kept = []
  await Promise.all(
    tasks.map(async (task, i) => {
      for (let step = 1; step <= 50; step++) {
        const pending = task.add(1)
        for (let k = 0; k < 20; k++) {
          const other = new Task(k)
          assert.equal(other.total, k)
          if (k % 4) other.dispose()
          else kept.push([other, k])
        }
        assert.equal(await pending, i + step)
      }
      const copy = await task.copied()
      task.dispose()
      assert.equal(copy.total, i + 50)
    }),
  )
  for (const [task, total] of kept) assert.equal(task.total, total)
})

test("threads that end release all their instances", async () => {
  // Each time a thread loads the addon, it opens one handle for every class.
  for (let i = 0; i < 4; i++) {
    const worker = new Worker(
      `const assert = require("node:assert/strict")
      const load = () => {
        const addon = { exports: {} }
        process.dlopen(addon, require("node:worker_threads").workerData)
        return addon.exports
      }
      const first = load()
      const words = Array.from({ length: 1000 }, (_, i) => new first.Word("word", i))
      for (let i = 0; i < 6000; i++) load()
      const { Word, Task } = load()
      const word = new Word("last", 1)
      assert.equal(word.text, "last")
      assert.equal(words[999].line, 999)
      new Task(1).add(1)`,
      { eval: true, workerData: binary },
    )
    assert.deepEqual(await once(worker, "exit"), [0])
  }
})
