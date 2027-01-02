import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test, { after, before } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-camel-case-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const example = readFileSync(new URL("../examples/retry.blood", import.meta.url), "utf8")
const source =
  example +
  `
/// Names with unusual parts.
pub struct RowOptions {
    /// The size of a page.
    pub page_size: u32 = 20,
    /// @js name=sort_by
    pub sort_by: Option<str> = .None,
    pub _first_row_2d: bool = false,
    pub utf_8_text__: str,
    pub inner_rows: Vec<Row>,
    pub Keeps_case: u8 = 1,
}
pub struct Row { pub row_id: u32 }
pub enum RowEvent { Was_Opened { row_id: u32, at_page: u32 }, All_Closed }
/// @js enum
pub enum SortOrder { Oldest_First, newest_first }
/// @js error
@derive(Show)
pub enum RowError { Not_Found { row_id: u32 }, TOO_MANY }

/// @js const
pub const FIRST_ROW: u32 = 1
/// @js const
pub const last_page: u32 = 9

pub fn read_options(row_options: RowOptions) -> RowOptions { row_options.clone() }
pub fn handle_events(all_events: Vec<RowEvent>) -> Vec<RowEvent> { all_events.clone() }
pub fn sort_order(the_order: SortOrder) -> SortOrder { the_order }
pub fn find_row(row_id: u32) -> Row fails { RowError } {
    if row_id == 0 { fail .Not_Found { row_id: row_id } }
    if row_id > 9 { fail .TOO_MANY }
    Row { row_id: row_id }
}
/// @js name=keep_this
pub fn rename_me(first_value: u32) -> u32 { first_value }
pub fn READ_raw_bytes(raw_bytes: [u8]) -> u64 { raw_bytes.len }
/// @js types=u32
pub fn copy_items<T: Clone>(all_items: Vec<T>) -> Vec<T> { all_items.clone() }
pub fn run_twice(start_at: u32, next_step: u32 -> u32) -> u32 { next_step(next_step(start_at)) }

pub struct RowReader { priv row_index: u32 }
pub fn RowReader.new(start_row: u32) -> RowReader { RowReader { row_index: start_row } }
pub fn RowReader.at_start() -> RowReader { RowReader { row_index: 0 } }
/// @js get
pub fn RowReader.row_index(reader: RowReader) -> u32 { reader.row_index }
/// @js set name=rowIndex
pub fn RowReader.move_to(mut reader: RowReader, new_index: u32) { reader.row_index = new_index }
pub fn RowReader.skip_rows(mut reader: RowReader, row_count: u32) -> u32 {
    reader.row_index += row_count
    reader.row_index
}
/// @js iterator
pub fn RowReader.next_row(mut reader: RowReader) -> Option<Row> {
    reader.row_index += 1
    if reader.row_index > 3 { .None } else { .Some(Row { row_id: reader.row_index }) }
}
/// @js external
pub struct RowPool { priv pool_size: u32 }
pub fn RowPool.new(pool_size: u32) -> RowPool { RowPool { pool_size: pool_size } }
pub fn RowPool.grow_by(mut row_pool: RowPool, row_count: u32) -> u32 {
    row_pool.pool_size += row_count
    row_pool.pool_size
}
`
const entry = join(dir, "retry.blood")
writeFileSync(entry, source)
const full = {
  pageSize: 20,
  sort_by: null,
  _firstRow2d: false,
  utf8Text__: "ሰላም",
  innerRows: [{ rowId: 7 }],
  Keeps_case: 1,
}

let native, web, output
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const wasm = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
})

for (const runtime of ["native", "web"])
  test(runtime + " exports functions, methods, parameters and fields in camelCase", () => {
    const api = runtime === "native" ? native : web
    assert.deepEqual(Object.keys(api).sort(), [
      "FIRST_ROW",
      "READ_raw_bytes",
      "RowPool",
      "RowReader",
      "SortOrder",
      "copyItems",
      "findRow",
      "handleEvents",
      "keep_this",
      "lastPage",
      "readOptions",
      "retryDelay",
      "runTwice",
      "sortOrder",
    ])
    assert.equal(api.retryDelay(3), 300)
    assert.equal(api.retryDelay(30, { baseDelayMs: 250, maxDelayMs: 2000 }), 2000)
    assert.deepEqual([api.FIRST_ROW, api.lastPage], [1, 9])
    const { utf8Text__, innerRows } = full
    assert.deepEqual(api.readOptions({ utf8Text__, innerRows }), full)
    assert.deepEqual(api.readOptions({ ...full, sort_by: "id" }), { ...full, sort_by: "id" })
    const events = [{ tag: "Was_Opened", value: { rowId: 1, atPage: 2 } }, { tag: "All_Closed" }]
    assert.deepEqual(api.handleEvents(events), events)
    assert.deepEqual(api.SortOrder, { Oldest_First: "Oldest_First", newest_first: "newest_first" })
    assert.equal(api.sortOrder("newest_first"), "newest_first")
    assert.deepEqual(api.findRow(9), { rowId: 9 })
    assert.throws(() => api.findRow(0), { code: "Not_Found", value: { rowId: 0 } })
    assert.throws(() => api.findRow(10), { code: "TOO_MANY" })
    assert.equal(api.keep_this(4), 4)
    assert.equal(api.READ_raw_bytes(new Uint8Array(3)), 3n)
    assert.deepEqual(api.copyItems(Uint32Array.of(5, 6)), Uint32Array.of(5, 6))
    assert.equal(
      api.runTwice(1, (n) => n + 1),
      3,
    )
    const reader = api.RowReader.atStart()
    assert.equal(reader.skipRows(2), 2)
    reader.rowIndex = 1
    assert.equal(reader.rowIndex, 1)
    assert.deepEqual([...reader], [{ rowId: 2 }, { rowId: 3 }])
    assert.equal(new api.RowReader(5).rowIndex, 5)
    assert.equal(api.RowPool.growBy(api.RowPool(1), 2), 3)
    for (const [call, name] of [
      [() => api.retryDelay("1"), "retryCount"],
      [() => api.retryDelay(1, { maxDelayMs: "1" }), "options.maxDelayMs"],
      [() => api.readOptions({ utf8Text__, innerRows: [{ rowId: "1" }] }), "rowOptions.innerRows"],
      [() => reader.skipRows("1"), "rowCount"],
      [() => new api.RowReader("1"), "startRow"],
      [() => api.RowPool.growBy(api.RowPool(1), "1"), "rowCount"],
    ])
      assert.throws(
        call,
        ({ code, message }) =>
          code === "ERR_INVALID_ARG_TYPE" && message.includes("argument `" + name),
      )
    assert.throws(() => api.readOptions({ utf_8_text__: "a", inner_rows: [] }), {
      code: "ERR_INVALID_ARG_TYPE",
    })
  })

test("workers and strict TypeScript use the converted names", async () => {
  const { binary } = build({ entry, outDir: join(dir, "worker"), async: ["retryDelay"] })
  assert.equal(await require(binary).retryDelay(2), 200)
  assert.throws(
    () => build({ entry, outDir: join(dir, "missing"), async: ["retry_delay"] }),
    /retry_delay/,
  )
  const types = generateTypes({ entry })
  assert.equal(types, readFileSync(output.types, "utf8"))
  assert.match(types, / {3}\* The size of a page\.\n {3}\*\/\n {2}pageSize\?: number/)
  assert.match(types, /readOptions\(rowOptions: RowOptions\): \$RowOptions/)
  assert.match(types, /runTwice\(startAt: number, nextStep: \(/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { RowPool, RowReader, findRow, handleEvents, lastPage, readOptions, retryDelay, type RetryOptions, type RowError } from "./native/index.js"
const options: RetryOptions = { baseDelayMs: 1 }
const wait: number = retryDelay(lastPage, options)
const rows: { rowId: number }[] = readOptions({ utf8Text__: "", innerRows: [findRow(1)] }).innerRows
for (const event of handleEvents([])) if (event.tag === "Was_Opened") event.value.atPage + event.value.rowId
const reader = RowReader.atStart(); reader.rowIndex = reader.skipRows(1); RowPool.growBy(RowPool(1), 1)
try { findRow(0) } catch (error) {
  const { code, value } = error as RowError
  if (code === "Not_Found") value.rowId + wait
}
// @ts-expect-error JavaScript does not see the Blood name.
retryDelay(1, { base_delay_ms: 1 })
`,
  )
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      "--strict",
      "--exactOptionalPropertyTypes",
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

test("names stay as written without the setting, and converted names cannot collide", () => {
  const plain = parseModule(example.replace("/// @js camelCase\n", ""))
  assert.equal(plain.functions[0].name, "retry_delay")
  assert.deepEqual(
    plain.functions[0].params.map((p) => p.name),
    ["retry_count", "options"],
  )
  assert(!JSON.stringify(plain.functions).includes("bloodName"))
  const parse = (text, marker = "camelCase") =>
    parseModule(`/// Docs.\n/// @js ${marker}\nnamespace bad\n${text}`, "bad.blood")
  const only = "Use only `/// @js camelCase` and `/// @js export image.filters` above a namespace."
  for (const [text, line, message, marker] of [
    ["pub fn f() {}", 2, only, "camelcase"],
    ["pub fn f() {}", 2, only, "camelCase async"],
    ["pub fn f() {}", 2, only, "name=other"],
    ["pub fn f() {}", 2, only, ""],
    ["/// @js camelCase\npub fn f() {}", 4, "Use `/// @js async name=publicName`"],
    ["pub fn a_b() {}\npub fn aB() {}", 5, "Duplicate export 'aB'. Rename one of them."],
    ["pub fn a_b() {}\n/// @js name=aB\npub fn c() {}", 6, "Duplicate export 'aB'."],
    ["pub fn f(a_b: u32,\naB: u32) {}", 5, "Duplicate parameter 'aB'. Rename it."],
    [
      "pub struct A { pub a_b: u32,\npub aB: u32 }\npub fn f(a: A) {}",
      5,
      "Invalid or duplicate field 'aB' in 'A'.",
    ],
    [
      "pub enum A { B { a_b: u32,\naB: u32 } }\npub fn f(a: A) {}",
      5,
      "Invalid or duplicate field 'aB' in 'A.B'.",
    ],
    [
      "pub struct A { priv n: u32 }\npub fn A.new() -> A { A { n: 1 } }\npub fn A.a_b() {}\npub fn A.aB() {}",
      7,
      "Duplicate export 'A.aB'. Rename one of them.",
    ],
    [
      "/// @js class name=aB\npub struct A { priv n: u32 }\npub fn A.new() -> A { A { n: 1 } }\npub fn a_b() {}",
      7,
      "Rename 'aB'. A class already uses this export.",
    ],
    [
      "pub struct A { priv n: u32 }\npub fn A.new() -> A { A { n: 1 } }\n/// @js iterator\npub fn A.next(mut a: A) -> Option<u32> { .None }\npub fn A.to_array(a: A) -> u32 { 1 }",
      4,
      "Rename 'A.toArray' with `name=`. JavaScript iterators already have this method.",
    ],
  ])
    assert.throws(
      () => parse(text, marker),
      ({ message: given }) => {
        assert.match(given, new RegExp(`^bad\\.blood:${line}:\\d+: `), text)
        assert(given.includes(message), `${text}\n${given}`)
        return true
      },
    )
  const names = (text) => parse(text).functions.map((fn) => fn.name)
  assert.deepEqual(
    names("pub fn _a_b_1() {}\npub fn a__b_() {}\npub fn a_1b() {}\npub fn A_b() {}"),
    ["_aB1", "aB_", "a1b", "A_b"],
  )
})
