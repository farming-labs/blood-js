import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-names-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source = `namespace goods

/// A box of goods.
pub struct Box { pub width: u32, pub height: u32 = 1 }
pub struct Result { pub value: Box, pub label: std.Option<std.Box<str>> }
pub struct Map { pub tiles: std.Vec<u8>, pub places: std.Map<str, Box> }
pub struct Vec { pub x: f64, pub y: f64 }
pub enum Option { Flag, Value(str) }
@derive(std.Eq, std.Hash)
pub enum Set { Small, Large }

pub fn area(box: Box) -> u32 { box.width * box.height }
pub fn kept(box: std.Box<Box>) -> std.Box<Box> { box.clone() }
pub fn pack(box: Box, label: str) -> Result {
    Result { value: box.clone(), label: .Some(std.Box.new(label.clone())) }
}
pub fn place(map: Map, key: str) -> std.Option<Box> {
    if map.places.get_view_str(key) is .Some(box) { .Some(box.to_owned()) } else { .None }
}
pub fn tiles(map: Map) -> std.Vec<u8> { map.tiles.clone() }
pub fn length(vec: Vec) -> f64 { vec.x + vec.y }
pub fn sum(rows: std.Vec<std.Vec<f64>>) -> f64 {
    let total = 0.0
    for row in rows { for x in row { total += x } }
    total
}
pub fn options(list: std.Vec<Option>) -> std.Option<std.Vec<Option>> { .Some(list.clone()) }
pub fn sizes(list: std.Set<Set>) -> std.Set<Set> { list.clone() }
pub fn sorted(map: std.BTreeMap<str, std.json.Value>) -> std.BTreeMap<str, std.json.Value> { map.clone() }
pub fn parse(text: str) -> std.Result<Box, str> {
    if text.len == 0 { return .Err("Expected text.") }
    .Ok(Box { width: text.len.to_u32() })
}
pub fn checked(text: str) -> std.Result<Result, str> {
    if text.len == 0 { return .Err("Expected a label.") }
    .Ok(pack(Box { width: 1 }, text))
}
pub fn change(box: Box, next: Box -> std.Option<Box>) -> std.Option<Box> { next(box) }
pub fn sized(box: Box = Box { width: 2 }, count: std.Box<u32> = std.Box.new(3u32)) -> u32 {
    box.width * count.get()
}
/// @js types=std.Vec<u32> name=firstList
/// @js types=Box name=firstBox
/// @js types=std.Box<Box> name=firstBoxed
pub fn first<T: std.Clone>(items: std.Vec<T>) -> std.Option<T> {
    if items.len() == 0u64 { .None } else { .Some(items[0].clone()) }
}
pub struct Counter { total: u32 }
pub fn Counter.new(total: u32) -> std.Result<Counter, str> {
    if total == 0u32 { return .Err("Start above zero.") }
    .Ok(Counter { total })
}
/// @js iterator
pub fn Counter.next(mut counter: Counter) -> std.Option<u32> {
    if counter.total == 0u32 { return .None }
    counter.total -= 1u32
    .Some(counter.total)
}
pub fn counters(n: u32) -> std.Vec<std.Option<Counter>> {
    let out = std.Vec.new<std.Option<Counter>>()
    for i in 1u32..n + 1u32 { out.push(.Some(Counter { total: i })) }
    out
}
`
const entry = join(dir, "goods.blood")
writeFileSync(entry, source)
let native, web, types
before(async () => {
  const output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  types = readFileSync(output.types, "utf8")
  const wasm = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  web = await instantiate(readFileSync(wasm.binary))
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)
  const box = { width: 2, height: 3 }

  test(runtime + " tells a type of the file from the one of Blood", () => {
    const { area, kept, length, pack, place, tiles } = api()
    assert.equal(area(box), 6)
    assert.deepEqual(kept(box), box)
    assert.deepEqual(pack({ width: 4 }, "a"), { value: { width: 4, height: 1 }, label: "a" })
    const map = { tiles: Uint8Array.of(1, 2), places: { a: box } }
    assert.deepEqual(place(map, "a"), box)
    assert.equal(place(map, "b"), null)
    assert.deepEqual([...tiles(map)], [1, 2])
    assert.equal(length({ x: 1, y: 2 }), 3)
    assert.throws(() => api().area(6), { code: "ERR_INVALID_ARG_TYPE" })
  })

  test(runtime + " converts types with their full names", () => {
    const { firstBox, firstBoxed, firstList, options, sizes, sorted, sum } = api()
    assert.equal(sum([Float64Array.of(1, 2), Float64Array.of(3)]), 6)
    assert.deepEqual(options([{ tag: "Flag" }, { tag: "Value", value: "b" }]), [
      { tag: "Flag" },
      { tag: "Value", value: "b" },
    ])
    assert.deepEqual(sizes(new Set(["Large", "Small"])), new Set(["Large", "Small"]))
    assert.deepEqual(Object.entries(sorted({ b: [1], a: null })), [
      ["a", null],
      ["b", [1]],
    ])
    assert.deepEqual(firstList([Uint32Array.of(1)]), Uint32Array.of(1))
    assert.deepEqual(firstBox([box]), box)
    assert.equal(firstBoxed([]), null)
  })

  test(runtime + " throws failures, calls back and fills in defaults", () => {
    const { Counter, change, checked, counters, parse, sized } = api()
    assert.deepEqual(parse("abc"), { width: 3, height: 1 })
    assert.throws(() => parse(""), { message: "Expected text." })
    assert.equal(checked("a").label, "a")
    assert.throws(() => checked(""), { message: "Expected a label." })
    assert.deepEqual(
      change(box, (given) => ({ ...given, width: 9 })),
      { width: 9, height: 3 },
    )
    assert.equal(sized(), 6)
    assert.equal(sized(box, 1), 2)
    assert.deepEqual([...new Counter(2)], [1, 0])
    assert.throws(() => new Counter(0), { message: "Start above zero." })
    assert.deepEqual(
      counters(2).map((counter) => [...counter]),
      [[0], [1, 0]],
    )
  })
}

test("declarations keep the types of the file apart from those of JavaScript", () => {
  for (const text of [
    "export interface Map {\n  tiles: globalThis.Uint8Array\n  places: { [key: string]: Box }\n}\n",
    'export type Set = "Small" | "Large"\n',
    "export declare function sizes(list: globalThis.Set<Set>): globalThis.Set<Set>\n",
    "export declare function parse(text: string): $Box\n",
    "export declare function checked(text: string): Result\n",
  ])
    assert.ok(types.includes(text), text)
})

test("other types of the standard library are refused by their full name", () => {
  for (const [text, line, message] of [
    ["pub fn f(a: std.Rc<u32>) { }", 2, /^Unsupported parameter type 'std\.Rc'\./],
    [
      "pub struct A { pub b: std.Arc<u32> }\npub fn f(a: A) { }",
      2,
      /^Unsupported field type 'std\.Arc'\./,
    ],
    ["pub fn f() -> Vec<std.Result<u8, str>> { }", 2, /^Unsupported return type 'std\.Result'\./],
    ["pub fn f(a: std.Option<std.Option<u8>>) { }", 2, /^Use Option<T> with a scalar/],
    [
      "pub fn f(a: std.Vec<std.json.Number>) { }",
      2,
      /^Unsupported parameter type 'std\.json\.Number'\./,
    ],
    ["pub fn f() -> Result { }", 2, /^Unsupported return type 'Result'\./],
  ])
    assert.throws(
      () => parseModule("namespace bad\n" + text, "bad.blood"),
      (error) => {
        const [, at, found] = /^bad\.blood:(\d+):\d+: (.*)$/s.exec(error.message)
        assert.equal(Number(at), line, error.message)
        assert.match(found, message)
        return true
      },
    )
})
