import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { before, after, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm } from "@farming-labs/blood-js"

const require = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), "blood-js-events-"))
let native, web
after(() => rmSync(dir, { force: true, recursive: true }))
before(async () => {
  const entry = join(dir, "events.blood")
  const code =
    readFileSync(new URL("../examples/events.blood", import.meta.url), "utf8") +
    `
@derive(Copy)
/// @js reference
pub struct JSReference { pub slot: u64 }
/// @js dataview
pub struct DataView { pub bytes: Vec<u8> }
/// @js utf16
pub struct UTF16String { pub units: Vec<u16> }
/// @js latin1
pub struct Latin1String { pub bytes: Vec<u8> }
/// @js clamped
pub struct Uint8ClampedArray { pub bytes: Vec<u8> }
/// @js arraybuffer
pub struct ArrayBuffer { pub bytes: Vec<u8> }
pub struct Frame {
  pub event: Event
  pub mark: JSReference
  pub label: UTF16String
  pub raw: DataView
  pub image: Uint8ClampedArray
}
pub fn sparse(items: Vec<Vec<Option<i64>>>) -> Vec<Vec<Option<i64>>> { items.clone() }
pub fn frames(items: Vec<Frame>) -> Vec<Frame> { items.clone() }
pub fn latin(items: Vec<Latin1String>) -> Vec<Latin1String> { items.clone() }
pub fn buffers(items: Vec<ArrayBuffer>) -> Vec<ArrayBuffer> { items.clone() }
pub fn marks(items: Vec<JSReference>) -> Vec<JSReference> { items.clone() }
pub fn matrices(items: Vec<Option<Vec<i32>>>) -> Vec<Option<Vec<i32>>> { items.clone() }
`
  writeFileSync(entry, code)
  const browser = buildWasm({ entry, outDir: join(dir, "web") })
  web = await (await import(pathToFileURL(browser.esm))).instantiate(readFileSync(browser.binary))
  writeFileSync(entry, code + "\npub fn queued(items: Vec<Event>) -> Vec<Event> { items.clone() }")
  native = require(
    build({ entry, outDir: join(dir, "addon"), release: true, async: ["queued"] }).binary,
  )
})

const event = { tag: "Batch", value: { label: "海", values: Int16Array.of(-2, 32767) } }
const events = [
  { tag: "Idle" },
  { tag: "Message", value: "a\0b" },
  { tag: "Sample", value: [1n << 61n, 1.25] },
  event,
]
for (const name of ["native", "web"]) {
  test(name + " preserves tags, tuples, nullable cells and optional typed rows", () => {
    const api = name === "native" ? native : web
    assert.deepEqual(api.events(events), events)
    assert.deepEqual(api.readings([null, 0n, 2n ** 64n - 1n]), [null, 0n, 2n ** 64n - 1n])
    assert.deepEqual(api.sparse([[null, -1n], []]), [[null, -1n], []])
    const rows = [Int32Array.of(20, -1), null, new Int32Array()]
    assert.deepEqual(api.matrices(rows), rows)
    assert.deepEqual(api.levels(["Error", "Info"]), ["Error", "Info"])
    assert.deepEqual(
      api.pairs([
        [3, "x"],
        [-1, "é"],
      ]),
      [
        [3, "x"],
        [-1, "é"],
      ],
    )
    let tags = 0,
      values = 0
    assert.deepEqual(
      api.events([
        {
          get tag() {
            tags++
            return "Message"
          },
          get value() {
            values++
            return "ok"
          },
        },
      ]),
      [{ tag: "Message", value: "ok" }],
    )
    assert.equal(tags, 1)
    assert.equal(values, 1)
    for (const [bad, path] of [
      [1, "items.1"],
      [{ tag: "Idle", value: null }, "items.1"],
      [{}, "items.1.tag"],
      [{ tag: 1 }, "items.1.tag"],
      [{ tag: "Missing" }, "items.1.tag"],
      [{ tag: "Message" }, "items.1.value"],
      [{ tag: "Message", value: 1 }, "items.1.value"],
      [{ tag: "Sample", value: [123, 0] }, "items.1.value.0"],
      [{ tag: "Batch", value: { label: "", values: [] } }, "items.1.value.values"],
    ])
      assert.throws(
        () => api.events([event, bad]),
        (error) => error.message.endsWith(`for argument \`${path}\`.`),
        path,
      )
    assert.throws(() => api.levels(["missing"]))
    assert.throws(() => api.pairs([[2]]))
    assert.throws(() => api.readings([undefined]))
    assert.deepEqual(api.events([event]), [event])
  })
  test(name + " checks tagged record fields, text units, byte offsets and live references", () => {
    const api = name === "native" ? native : web
    const bytes = Uint8Array.of(0, 255, 42, 0)
    const mark = api.createReference({})
    const frame = {
      event,
      mark,
      label: "x\ud800",
      raw: new DataView(bytes.buffer, 1, 2),
      image: new Uint8ClampedArray(bytes.buffer, 1, 2),
    }
    const [output] = api.frames([frame])
    assert.equal(output.mark, mark)
    assert.equal(api.marks([mark])[0], mark)
    assert.deepEqual(output.event, event)
    assert.equal(output.label, frame.label)
    assert.deepEqual(output.image, Uint8ClampedArray.of(255, 42))
    assert.equal(output.raw.getUint16(0), 0xff2a)
    assert.deepEqual(api.buffers([bytes.buffer]), [bytes.buffer])
    assert.deepEqual(api.latin(["ÿ", ""]), ["ÿ", ""])
    assert.throws(() => api.latin(["海"]))
    api.disposeReference(mark)
    assert.throws(() => api.frames([frame]), { code: "ERR_BLOOD_REFERENCE" })
  })
}
test("a worker snapshots just the chosen payload", async () => {
  const data = Int16Array.of(1, -5, 7, 9)
  const pending = native.queued([
    { tag: "Batch", value: { label: "Y", values: data.subarray(1, 3) } },
  ])
  data.fill(0)
  assert.deepEqual(await pending, [
    { tag: "Batch", value: { label: "Y", values: Int16Array.of(-5, 7) } },
  ])
})
test("events and nullable cells preserve their TypeScript declarations", () => {
  writeFileSync(
    join(dir, "app.mts"),
    `
import {events, readings, levels, pairs, matrices, type Event, type Level} from "./addon/index.js"
const a: Event[] = events([{tag:"Sample",value:[42n,3]}])
const b: (bigint | null)[] = readings([42n,null])
const c: Level[]=levels(["Info"])
const d: [number,string][] = pairs([[42,"text"]])
const e: (Int32Array | null)[] = matrices([null,new Int32Array()])
// @ts-expect-error Idle has no data.
events([{tag:"Idle",value:1}])
// @ts-expect-error The array is required even though its items are optional.
readings(null)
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
      "app.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})
