import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { isMarkedAsUntransferable, Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { renderBridge } from "../dist/bridge.js"
import { renderAddon } from "../dist/addon.js"
import { parseModule } from "../dist/signatures.js"

const example = fileURLToPath(new URL("../examples/move.blood", import.meta.url))
const source = readFileSync(example, "utf8")

test("move consumes a numeric vector and preserves the JS argument type", () => {
  assert.match(
    generateTypes({ entry: example }),
    /withFirst\(bytes: globalThis.Uint8Array, first: number\): globalThis.Uint8Array/,
  )
  const mod = parseModule(source)
  assert.match(renderAddon(mod, new Set()), /bj_borrow_array\(env, argv\[0\]/)
  const workers = new Set(["withFirst"])
  const addon = renderAddon(mod, workers)
  assert.match(
    addon,
    /bj_borrow_array\(env, argv\[0\], "bytes", &view, .* && bj_capture_u8\(env, view, &call->v0,/,
  )
  assert.doesNotMatch(addon, /bj_read_array|bj_capture_f64/)
  assert.match(addon, /bj_vector_drop_u8\(call->v\d+\)/)
  const { bridge } = renderBridge(mod, false, undefined, workers)
  assert.match(bridge, /@export\("bj_snapshot_u8"\)/)
  assert.match(bridge, /std.hot.try_box_into_inner<Vec<u8>>/)
  assert.doesNotMatch(renderBridge(mod, true).bridge, /bj_snapshot|try_box_into_inner/)
  assert.equal(bridge.match(/@export\("bj_vector_drop_u8"\)/g)?.length, 1)
})

test("only an argument that Blood borrows cannot move", () => {
  const borrowed = "Remove `move`. Blood can only borrow a callback."
  const inside = "Remove `move` from this tuple. Put it in front of the whole parameter."
  for (const [declaration, expected] of [
    ["fn f(move data: [u8]) { }", "Use `move data: Vec<u8>`. Blood only borrows a [u8]."],
    ["fn f(move step: u32 -> u32) { }", borrowed],
    ["fn f(move step: () -> ()) { }", borrowed],
    ["fn f(move mut data: Vec<u8>) { }", "Use `move` or `mut` on a parameter, never both."],
    ["fn f(pair: (move str, u32)) { }", inside],
    ["fn f(step: ((move str, u32)) -> ()) { }", inside],
    ["fn f() -> (move str, u32) { }", inside],
    ...["Counter", "Option<Counter>"].map((type) => [
      `struct Counter { priv n: u32 }
pub fn Counter.new() -> Counter { }
pub fn f(move counter: ${type}) { }`,
      "Remove `move`. JavaScript can still use this Counter after the call.",
    ]),
  ])
    assert.throws(
      () => parseModule(`namespace moves\npub ${declaration}`),
      ({ message }) => message.replace(/^entry\.blood:\d+:\d+: /, "") === expected,
      declaration,
    )
})

// A Blood type, and values that arrive unchanged.
const contents = {
  Number: ["f64", [1.5, -0]],
  Whole: ["u32", [0, 4294967295]],
  Big: ["i64", [-(2n ** 63n), 7n]],
  Flag: ["bool", [true, false]],
  Text: ["str", ["", "ሰላም\0", "a".repeat(200)]],
  Bytes: ["Vec<u8>", [Buffer.of(), Buffer.of(1, 2)]],
  Floats: ["Vec<f64>", [new Float64Array(), Float64Array.of(1.5, -2)]],
  Key: ["[u8; 3]", [Buffer.of(1, 2, 3)]],
  Names: ["[str; 2]", [["a", "b"]]],
  Words: ["Vec<str>", [[], ["a", "海"]]],
  Hue: ["Color", ["Red", "Green"]],
  Gain: ["Volume", [0, 0.25]],
  Day: ["JSDate", [new Date(-5)]],
  Units: ["UTF16String", ["", "\ud800a"]],
  Latin: ["Latin1String", ["", "é"]],
  Memory: ["ArrayBuffer", [new ArrayBuffer(0), Uint8Array.of(1, 2).buffer]],
  Pair: ["(u32, str)", [[3, "b"]]],
  Rows: ["Vec<Vec<Row>>", [[[{ id: 1, name: "a" }], []]]],
  Lookup: ["Map<str, Row>", [{ b: { id: 1, name: "" } }, {}]],
  Unique: ["Set<str>", [new Set(["b", "a"])]],
  Sorted: ["std.BTreeMap<str, u64>", [{ a: 1n, b: 2n }]],
  Line: ["Row", [{ id: 9, name: "x" }]],
  News: ["Event", [{ tag: "Idle" }, { tag: "Sent", value: { id: 1, name: "n" } }]],
  Chain: ["Node", [{ value: 1, next: { value: 2, next: null } }]],
  Hidden: ["Box<Row>", [{ id: 2, name: "y" }]],
  Title: ["Title", ["", "b"]],
  Either: ["Key", [3, "c"]],
  Data: ["std.json.Value", [null, 1.5, { a: [true, "b"] }]],
  Perhaps: ["Option<Row>", [null, { id: 3, name: "z" }]],
  Possibly: ["Option<Vec<u8>>", [null, Buffer.of(), Buffer.of(5)]],
}
const kinds = Object.entries(contents)
const everything = `namespace moving

/// @js date
pub struct JSDate { pub milliseconds: i64 }
/// @js latin1
pub struct Latin1String { pub bytes: Vec<u8> }
/// @js utf16
pub struct UTF16String { pub units: Vec<u16> }
/// @js arraybuffer
pub struct ArrayBuffer { pub bytes: Vec<u8> }
/// @js path
pub struct FilePath { pub text: str }
/// @js opaque
pub struct JSValue { pub slot: u64 }
/// @js reference
pub struct JSReference { pub slot: u64 }
/// @js transparent
pub struct Title { pub text: str }
/// @js union
pub enum Key { Id(u32), Name(str) }
pub enum Color { Red, Green }
pub type Volume = f64 where self >= 0.0 && self <= 1.0
pub struct Row { pub id: u32, pub name: str }
pub enum Event { Idle, Sent(Row) }
pub struct Node { pub value: u32, pub next: Option<Box<Node>> = .None }
priv fn seen<T>(value: T) -> bool { true }

${kinds
  .map(
    ([name, [type]]) => `pub fn one${name}(move value: ${type}) -> ${type} { value }
/// @js async
pub fn later${name}(move value: ${type}) -> ${type} { value }
pub fn checked${name}(move value: ${type}, go: bool) -> ${type} requires seen(value) && go { value }
pub fn call${name}(
    move value: ${type}, move other: ${type}, change: (move ${type}) -> ${type},
) -> (${type}, ${type}) {
    let first = change(move value)
    (move first, change(move other))
}`,
  )
  .join("\n")}

/// A list of rows.
pub struct Shelf { priv title: str, priv rows: Vec<Row> }
pub fn Shelf.new(move title: str = "none", move rows: Vec<Row> = [Row { id: 7, name: "first" }]) -> Shelf {
    Shelf { title: move title, rows: move rows }
}
pub fn Shelf.put(mut shelf: Shelf, move row: Row) -> u64 requires row.id > 0 {
    shelf.rows.push(move row)
    shelf.rows.len()
}
/// @js get name=title
pub fn Shelf.read(shelf: Shelf) -> str { shelf.title.clone() }
/// @js set name=title
pub fn Shelf.write(mut shelf: Shelf, move title: str) { shelf.title = move title }
pub fn Shelf.rows(shelf: Shelf) -> Vec<Row> { shelf.rows.clone() }
pub fn Shelf.of(move row: Row) -> Shelf { Shelf { title: "", rows: [move row] } }

pub fn Row.rename(move row: Row, move name: str) -> Row { row.name = move name; row }
pub fn join(move parts: Vec<str> = ["a", "b"], move last: str = "c") -> Vec<str> {
    parts.push(move last)
    parts
}
/// @js types=Row name=lastRow
/// @js types=str name=lastText
pub fn last<T>(move items: Vec<T>) -> Option<T> { items.try_pop() }
pub fn known(move row: Row) -> Result<Row, str> {
    if row.id == 0 { return .Err("Row '\${row.name}' has no id.") }
    .Ok(move row)
}
pub fn place(move path: FilePath) -> FilePath { path }
pub fn same(move value: JSValue, see: (move JSValue, str) -> JSValue) -> JSValue { see(move value, "x") }
pub fn hold(move reference: JSReference) -> JSReference { reference }
/// Write a number of copies.
pub fn fill(move by: f64, move times: Volume, mut out: [f64]) {
    for i in 0u64..out.len { out[i] = by * times }
}
`

test("every other argument can move", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-moving-"))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const entry = join(root, "moving.blood")
  writeFileSync(entry, everything)
  const native = createRequire(import.meta.url)(build({ entry, outDir: join(root, "node") }).binary)
  const webEntry = join(root, "web.blood")
  writeFileSync(webEntry, everything.replace(/^\/\/\/ @js async\n/gm, ""))
  const wasm = buildWasm({ entry: webEntry, outDir: join(root, "web") })
  const web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  const plain = (value) => (Buffer.isBuffer(value) ? new Uint8Array(value) : value)
  for (const api of [native, web]) {
    for (const [name, [, values]] of kinds)
      for (const value of values) {
        const before = structuredClone(value)
        // WebAssembly returns a plain Uint8Array instead of a Buffer.
        const expected = api === web ? plain(value) : value
        const seen = []
        const change = (item) => (seen.push(item), item)
        assert.deepEqual(api["one" + name](value), expected, name)
        assert.deepEqual(api["checked" + name](value, true), expected, name)
        assert.throws(() => api["checked" + name](value, false), { code: "ERR_BLOOD_REQUIRES" })
        assert.deepEqual(api["call" + name](value, value, change), [expected, expected], name)
        assert.deepEqual(seen, [expected, expected], name)
        if (api === native) assert.deepEqual(await api["later" + name](value), expected, name)
        assert.deepEqual(plain(value), before, name)
      }

    const row = { id: 1, name: "a" }
    const shelf = new api.Shelf()
    assert.equal(shelf.title, "none")
    assert.equal(shelf.put(row), 2n)
    assert.throws(() => shelf.put({ id: 0, name: "" }), { code: "ERR_BLOOD_REQUIRES" })
    shelf.title = "ሰ"
    assert.equal(shelf.title, "ሰ")
    assert.deepEqual(shelf.rows(), [{ id: 7, name: "first" }, row])
    assert.deepEqual(new api.Shelf("b", [row, row]).rows(), [row, row])
    assert.deepEqual(api.Shelf.of(row).rows(), [row])
    assert.deepEqual(api.Row.rename(row, "b"), { id: 1, name: "b" })
    assert.deepEqual(row, { id: 1, name: "a" })
    assert.deepEqual(api.join(), ["a", "b", "c"])
    assert.deepEqual(api.join(undefined, "d"), ["a", "b", "d"])
    assert.deepEqual(api.join([]), ["c"])
    assert.deepEqual(api.lastRow([row, { id: 2, name: "" }]), { id: 2, name: "" })
    assert.equal(api.lastText([]), null)
    assert.deepEqual(api.known(row), row)
    assert.throws(() => api.known({ id: 0, name: "x" }), {
      code: "ERR_BLOOD_RESULT",
      message: "Row 'x' has no id.",
    })
    assert.equal(api.place("/tmp"), "/tmp")
    const value = {}
    assert.equal(
      api.same(value, (item, text) => (assert.equal(text, "x"), item)),
      value,
    )
    const reference = api.createReference(value)
    assert.equal(api.getReference(api.hold(reference)), value)
    api.disposeReference(reference)
    const out = new Float64Array(2)
    api.fill(3, 0.5, out)
    assert.deepEqual(out, Float64Array.of(1.5, 1.5))
  }
})

test("moving a fresh vector leaves even overlapping JS inputs intact", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-move-"))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const entry = join(root, "transform.blood")
  writeFileSync(
    entry,
    source +
      `
pub fn offset(move data: Vec<i32>, move other: Vec<i32>) -> Vec<i32> {
    data[0] = 0i32
    data[1] = other[0]
    data
}
pub fn queued(move bytes: Vec<u8>) -> Vec<u8> { bytes }
pub struct Choice { pub yes: bool }
pub fn after_read(move bytes: Vec<u8>, choice: Choice) -> Vec<u8> {
    assert choice.yes
    bytes
}
pub fn after_call(move bytes: Vec<u8>, signal: () -> bool) -> Vec<u8> {
    assert signal()
    bytes
}
/// @js types=u16 name=words
pub fn identity<T>(move values: Vec<T>) -> Vec<T> { values }
`,
  )
  const addon = build({ entry, release: true, async: ["queued"], outDir: join(root, "native") })
  const api = createRequire(import.meta.url)(addon.binary)
  const wasm = buildWasm({ entry, outDir: join(root, "web") })
  const web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  for (const mod of [api, web]) {
    const { withFirst, scale, offset } = mod
    const samples = Float64Array.of(1, -0.5, 21, 1).subarray(1, 3)
    const scaled = scale(samples, 2)
    assert.deepEqual(scaled, Float64Array.of(-1, 42))
    assert.deepEqual(samples, Float64Array.of(-0.5, 21))
    if (mod === api) assert.ok(isMarkedAsUntransferable(scaled.buffer))
    const bytes = Buffer.of(11, 20, 22, 33).subarray(1, 3)
    const changed = withFirst(bytes, 42)
    assert.deepEqual([...changed], [42, 22])
    assert.deepEqual([...bytes], [20, 22])
    assert.equal(withFirst(Buffer.alloc(0), 2).length, 0)
    const a = Int32Array.of(3, -20, 22, 7).subarray(1, 3)
    assert.deepEqual(offset(a, a), Int32Array.of(0, -20))
    assert.deepEqual(a, Int32Array.of(-20, 22))
    assert.throws(() => withFirst(a, 42), { code: "ERR_INVALID_ARG_TYPE" })
  }
  const words = Uint16Array.of(65535, 42)
  for (const mod of [api, web]) {
    const result = mod.words(words)
    assert.deepEqual(result, words)
    assert.notEqual(result.buffer, words.buffer)
  }
  for (const method of ["after_call", "after_read"]) {
    const selected = Uint8Array.of(3, 20, 22, 4).subarray(1, 3)
    function detach() {
      structuredClone(selected.buffer, { transfer: [selected.buffer] })
      return true
    }
    const flag =
      method === "after_call"
        ? detach
        : {
            get yes() {
              return detach()
            },
          }
    assert.deepEqual(api[method](selected, flag), Buffer.of(20, 22))
    assert.equal(selected.byteLength, 0)
    assert.throws(() => api.withFirst(selected, 3), { code: "ERR_INVALID_ARG_TYPE" })
  }
  assert.throws(() => api.withFirst(new Uint8Array(new SharedArrayBuffer(2)), 1), {
    code: "ERR_INVALID_ARG_TYPE",
  })
  const input = Buffer.alloc(1048576, 17)
  assert.ok(isMarkedAsUntransferable(api.withFirst(input, 42).buffer))
  const pending = api.queued(input)
  input.fill(0)
  const output = await pending
  assert.deepEqual(output, Buffer.alloc(1048576, 17))
  assert.ok(!isMarkedAsUntransferable(output.buffer))
})

test("worker vectors preserve the snapshot through mutation, cancellation and shutdown", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-snapshot-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const entry = join(root, "snapshots.blood")
  writeFileSync(
    entry,
    `namespace snapshots
/// @js async external
pub fn copy(move bytes: Vec<u8>) -> Vec<u8> { bytes }
/// @js async
pub fn maybe(bytes: Option<Vec<u8>>) -> Option<Vec<u8>> { bytes.clone() }
/// @js async external
pub fn select(move a: Vec<i32>, b: Vec<i32>) -> Vec<i32> {
    a[0] = b[1]
    a
}
pub struct Choice { pub yes: bool }
/// @js async
pub fn validate(bytes: Vec<u8>, choice: Choice) -> u8 {
    assert choice.yes
    bytes[0]
}
`,
  )
  const { binary } = build({ entry, release: true, outDir: join(root, "native") })
  const api = createRequire(import.meta.url)(binary)
  const view = Uint8Array.of(0, 20, 22, 0).subarray(1, 3)
  const moved = api.copy(view)
  const optional = api.maybe(view)
  const checked = api.validate(view, {
    get yes() {
      structuredClone(view.buffer, { transfer: [view.buffer] })
      return true
    },
  })
  assert.equal(view.byteLength, 0)
  assert.equal(await checked, 20)
  const bytes = await moved
  assert.deepEqual(bytes, Buffer.of(20, 22))
  assert.ok(isMarkedAsUntransferable(bytes.buffer))
  bytes.fill(0)
  assert.deepEqual(await optional, Buffer.of(20, 22))
  assert.equal(await api.maybe(null), null)
  assert.deepEqual(await api.maybe(Buffer.alloc(0)), Buffer.alloc(0))
  assert.deepEqual(await api.copy(Buffer.alloc(0)), Buffer.alloc(0))
  await assert.rejects(api.copy(view), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(api.copy(new Uint8Array(new SharedArrayBuffer(4))), {
    code: "ERR_INVALID_ARG_TYPE",
  })
  const ints = Int32Array.of(3, -20, 22, 7).subarray(1, 3)
  const selected = api.select(ints, ints)
  ints.fill(0)
  assert.deepEqual(await selected, Int32Array.of(22, 22))
  await assert.rejects(api.select(ints, view), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(api.select(ints, Int32Array.of(4)), { code: "ERR_BLOOD_TRAP" })
  const input = Buffer.alloc(1024 * 1024 + 13, 42)
  await assert.rejects(api.copy(input, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  const controller = new AbortController()
  const job = api.copy(input, controller.signal)
  controller.abort()
  await assert.rejects(job, { code: "ERR_BLOOD_CANCELLED" })
  const worker = new Worker(
    `
    const {parentPort, workerData}=require("node:worker_threads")
    const {copy}=require(workerData)
    const bytes=Buffer.alloc(1024*1024,42)
    globalThis.pending=Array.from({length:8},()=>copy(bytes))
    parentPort.postMessage("queued")
  `,
    { eval: true, workerData: binary },
  )
  try {
    await new Promise((resolve, reject) => {
      worker.once("message", resolve)
      worker.once("error", reject)
      worker.once("exit", (code) =>
        reject(new Error("Worker exited before queuing calls, code " + code)),
      )
    })
  } finally {
    await worker.terminate()
  }
  assert.deepEqual(await api.copy(input), input)
})
