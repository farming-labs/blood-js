import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-transparent-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
// The type of the only field, and values that arrive unchanged.
const contents = {
  Number: ["f64", [1.5, -0]],
  Whole: ["u32", [0, 4294967295]],
  Big: ["i64", [-(2n ** 63n), 7n]],
  Flag: ["bool", [true, false]],
  Text: ["str", ["", "ሰላም\0", "a".repeat(200)]],
  Bytes: ["Vec<u8>", [Buffer.of(), Buffer.of(1, 2)]],
  Floats: ["Vec<f64>", [new Float64Array(), Float64Array.of(1.5, -2)]],
  Key: ["[u8; 3]", [Buffer.of(1, 2, 3)]],
  Words: ["Vec<str>", [[], ["a", "海"]]],
  Hue: ["Color", ["Red", "Green"]],
  Gain: ["Volume", [0, 0.25]],
  Day: ["JSDate", [new Date(-5)]],
  Pair: ["(u32, str)", [[3, "b"]]],
  Rows: ["Vec<Vec<Row>>", [[[{ id: 1, name: "a" }], []]]],
  Lookup: ["Map<str, Row>", [{ b: { id: 1, name: "" } }, {}]],
  Unique: ["Set<str>", [new Set(["b", "a"])]],
  Sorted: ["std.BTreeMap<str, u64>", [{ a: 1n, b: 2n }]],
  Line: ["Row", [{ id: 9, name: "x" }]],
  News: ["Event", [{ tag: "Idle" }, { tag: "Sent", value: { id: 1, name: "n" } }]],
  Chain: ["Node", [{ value: 1, next: { value: 2, next: null } }]],
  Hidden: ["Box<Row>", [{ id: 2, name: "y" }]],
}
const source =
  `namespace wrapped

/// @js date
pub struct JSDate { pub milliseconds: i64 }
/// @js opaque
pub struct JSValue { pub slot: u64 }
/// @js reference
pub struct JSReference { pub slot: u64 }
/// @js utf16
pub struct UTF16String { pub units: Vec<u16> }
pub enum Color { Red, Green }
pub type Volume = f64 where self >= 0.0 && self <= 1.0
pub struct Row { pub id: u32, pub name: str }
pub enum Event { Idle, Sent(Row) }
pub struct Node { pub value: u32, pub next: Option<Box<Node>> = .None }

${Object.entries(contents)
  .map(
    ([name, [type]]) => `/// @js transparent
pub struct ${name} { pub value: ${type} }
/// @js transparent
pub struct Maybe${name} { pub value: Option<${type}> }
/// @js transparent
pub struct Twice${name} { pub value: ${name} }
pub struct Hold${name} {
    pub one: ${name},
    pub maybe: Option<${name}>,
    pub none: Maybe${name},
    pub twice: Twice${name},
    pub perhaps: Option<Twice${name}>,
    pub list: Vec<${name}>,
    pub boxed: Box<${name}>,
    pub pair: (${name}, u8),
    pub map: Map<str, ${name}>,
    pub array: [${name}; 2],
}
pub fn one${name}(value: ${name}) -> ${name} { value.clone() }
pub fn maybe${name}(value: Option<${name}>, none: Maybe${name}) -> (Option<${name}>, Maybe${name}) {
    (value.clone(), none.clone())
}
pub fn hold${name}(value: Hold${name}) -> Hold${name} { value.clone() }
pub fn call${name}(
    value: ${name},
    change: ${name} -> ${name},
    other: (Option<${name}>, Twice${name}) -> Maybe${name},
) -> (${name}, Maybe${name}) {
    (change(value), other(.Some(value.clone()), Twice${name} { value: value.clone() }))
}`,
  )
  .join("\n")}

/// The number of an order.
/// @js transparent
@derive(Copy, Eq, Hash, Ord, Show)
pub struct OrderId { pub raw: u64 }
/// @js transparent
@derive(Eq, Ord, Show)
pub struct Title { pub r#type: str }
/// @js const
pub const first_order: OrderId = OrderId { raw: 1u64 }
/// @js const
pub const untitled: Title = Title { r#type: "untitled" }

pub fn unique(ids: Set<OrderId>, titles: std.BTreeSet<Title>) -> (Set<OrderId>, u64) {
    (ids.clone(), titles.len())
}
pub fn sorted(ids: Vec<OrderId>) -> std.BTreeSet<OrderId> {
    let out = std.BTreeSet.new<OrderId>()
    for id in ids { out.insert(id) }
    out
}
pub fn fill(id: OrderId, scale: Box<f64>, mut out: [f64]) {
    for i in 0u64..out.len { out[i] = id.raw.to_f64() * scale.get() }
}
/// @js types=OrderId
/// @js types=Title name=lastTitle
pub fn last<T: std.Clone>(values: Vec<T>) -> Option<T> {
    if values.len() == 0u64 { .None } else { .Some(values[values.len() - 1u64].clone()) }
}

/// @js union
pub enum Key2 { Id(OrderId), Name(Title), Nothing }
pub fn key(value: Key2) -> Key2 { value.clone() }
/// @js tag=type
pub enum Change { Renamed { id: OrderId, title: Title }, Removed { id: OrderId } }
pub fn change(value: Change) -> Change { value.clone() }
/// @js error
@derive(Show)
pub enum OrderError { Unknown(OrderId), Closed { id: OrderId, by: Title } }
pub fn cancel(id: OrderId) -> Title fails { OrderError } {
    if id.raw == 0u64 { fail .Unknown(id) }
    if id.raw == 1u64 { fail .Closed { id: id, by: Title { r#type: "me" } } }
    Title { r#type: "done" }
}

/// What to print.
pub struct Options { pub id: OrderId, pub title: Title = Title { r#type: "none" } }
/// How to print it.
/// @js transparent
pub struct Setup { pub options: Options }
pub fn setup(value: Setup) -> Setup { value.clone() }
/// @js transparent
pub struct Timeout { pub ms: u32 = 30 }
pub fn timeout(value: Timeout = Timeout { }) -> Timeout { value.clone() }
pub fn label(id: OrderId = OrderId { raw: 7u64 }, title: Title = Title { r#type: "a" }) -> str {
    "\${id.raw} \${title.r#type}"
}

/// @js transparent
pub struct Anything { pub value: JSValue }
/// @js transparent
pub struct Held { pub value: JSReference }
/// @js transparent
pub struct Wide { pub value: UTF16String }
/// @js transparent
pub struct Data { pub value: std.json.Value }
pub fn anything(value: Anything) -> Vec<Anything> { [value.clone(), value.clone()] }
pub fn held(value: Held) -> Held { value.clone() }
pub fn wide(value: Wide, same: Wide -> Wide) -> Wide { same(value) }
pub fn data(value: Data, same: Data -> Data) -> Data { same(value) }

// The types below contain each other. Only the named ones are objects in JavaScript.
/// @js transparent
pub struct Children { pub items: Vec<Folder> }
pub struct Folder { pub title: Title, pub children: Children }
/// @js transparent
pub struct Link { pub to: Option<Box<Step>> }
/// @js tag=type
pub enum Step { Stop, Go { id: OrderId, next: Link }, Fork { left: Link, right: Link } }
pub fn children(value: Children) -> Children { value.clone() }
pub fn folder(value: Folder) -> Folder { value.clone() }
pub fn link(value: Link) -> Link { value.clone() }

/// @js transparent name=Sku
pub struct ProductCode {
    /// The code on the label.
    /// @js type \`sku-\${number}\`
    pub text: str,
}
pub fn code(value: ProductCode) -> ProductCode { value.clone() }
/// A person.
/// @js transparent
pub struct UserId {
    /// Starts at 1.
    /// @js type bigint & { readonly kind: "user" }
    pub raw: u64,
}
pub fn UserId.new(raw: u64) -> UserId { UserId { raw: raw } }
pub fn greet(user: UserId) -> str { "Hello \${user.raw}" }
pub fn ship(id: OrderId, title: Title) -> OrderId
    requires id.raw > 0u64
    requires title.r#type.len > 0u64
{ id }

/// @js async
pub fn later(id: OrderId, times: u32) -> Vec<OrderId> { [id for _ in 0u32..times] }
/// @js async
pub fn measure(data: Bytes, more: Option<Floats>, key: Key) -> (Bytes, u64) {
    let extra = if more is .Some(floats) { floats.value.len() } else { 0u64 }
    (data.clone(), extra + key.value.len)
}
/// @js await
pub fn ask(id: OrderId, answer: OrderId -> Title) -> Title { answer(id) }

pub fn OrderId.new(raw: u64) -> OrderId { OrderId { raw: raw } }
pub fn OrderId.next(id: OrderId) -> OrderId { OrderId { raw: id.raw + 1u64 } }

pub struct Basket { owner: OrderId, items: Vec<OrderId> }
pub fn Basket.new(owner: OrderId) -> Basket { Basket { owner: owner, items: [] } }
/// @js get
pub fn Basket.owner(basket: Basket) -> OrderId { basket.owner }
/// @js set name=owner
pub fn Basket.set_owner(mut basket: Basket, value: OrderId) { basket.owner = value }
/// @js this
pub fn Basket.add(mut basket: Basket, ids: Vec<OrderId>) { for id in ids { basket.items.push(id) } }
/// @js iterator
pub fn Basket.next(mut basket: Basket) -> Option<OrderId> { basket.items.try_pop() }
/// @js transparent
pub struct Baskets { pub all: Vec<Basket> }
pub struct Shelf { pub baskets: Baskets, pub more: Option<Box<Baskets>> }
pub fn baskets(owners: Vec<OrderId>) -> Baskets {
    let all = Vec.new<Basket>()
    for owner in owners { all.push(Basket.new(owner)) }
    Baskets { all: move all }
}
pub fn shelf(owners: Vec<OrderId>, full: bool) -> Option<Shelf> {
    if owners.len() == 0u64 { return .None }
    let more: Option<Box<Baskets>> = if full { .Some(Box.new(baskets(owners))) } else { .None }
    .Some(Shelf { baskets: baskets(owners), more: move more })
}
` +
  readFileSync(new URL("../examples/orders.blood", import.meta.url), "utf8")
    .replace(/^namespace \w+\s*/, "")
    .replace(/\/\/\/ The number of an order\.[^}]*\}\n/, "")
const entry = join(dir, "wrapped.blood")
writeFileSync(entry, source)
let native, web, output, load
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  // A browser has no worker pool.
  const sync = source.replace(/^\/\/\/ @js async\n/gm, "").replace(/^\/\/\/ @js await\n.*\n/m, "")
  writeFileSync(webEntry, sync)
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  load = () => instantiate(readFileSync(wasm.binary))
  web = await load()
})

// Blood returns plain typed arrays in WebAssembly and a Buffer for bytes in Node.
function plain(value) {
  if (ArrayBuffer.isView(value)) return [value.constructor.name === "Buffer", ...value].slice(1)
  if (value instanceof Date || value instanceof Set) return value
  if (Array.isArray(value)) return value.map(plain)
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]))
  return value
}

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " passes the value of every transparent struct", () => {
    for (const [name, [, values]] of Object.entries(contents)) {
      for (const value of values) {
        const expected = plain(value)
        assert.deepEqual(plain(api()["one" + name](value)), expected, name)
        assert.deepEqual(plain(api()["maybe" + name](value, value)), [expected, expected])
        const held = {
          one: value,
          maybe: value,
          none: value,
          twice: value,
          perhaps: value,
          list: [value, value],
          boxed: value,
          pair: [value, 1],
          map: { a: value },
          array: [value, value],
        }
        assert.deepEqual(plain(api()["hold" + name](held)), plain(held), name)
        const empty = { ...held, maybe: null, none: null, perhaps: null, list: [], map: {} }
        assert.deepEqual(plain(api()["hold" + name](empty)), plain(empty), name)
      }
      assert.deepEqual(api()["maybe" + name](null, null), [null, null])
      assert.throws(() => api()["one" + name](Symbol()), {
        code: "ERR_INVALID_ARG_TYPE",
        message: /for argument `value`\.$/,
      })
    }
  })

  test(runtime + " passes transparent structs through callbacks", () => {
    for (const [name, [, values]] of Object.entries(contents)) {
      const [first] = values
      const last = values.at(-1)
      const seen = []
      const result = api()["call" + name](
        first,
        (value) => (seen.push(plain(value)), last),
        (...args) => (seen.push(plain(args)), null),
      )
      assert.deepEqual(plain(result), [plain(last), null], name)
      assert.deepEqual(seen, [plain(first), [plain(first), plain(first)]], name)
      const [, other] = api()["call" + name](
        first,
        (value) => value,
        () => last,
      )
      assert.deepEqual(plain(other), plain(last), name)
    }
  })

  test(runtime + " names the argument without the struct", () => {
    const { children, holdRows, oneGain, unique } = api()
    assert.throws(() => oneGain(2), {
      name: "RangeError",
      message: "Pass a valid Volume (`self >= 0.0 && self <= 1.0`) for argument `value`.",
    })
    const held = { one: [], maybe: null, none: null, twice: [], perhaps: null, list: [] }
    assert.throws(() => holdRows({ ...held, twice: [[{ id: 1, name: 2 }]] }), {
      message: "Pass a string for argument `value.twice.0.0.name`.",
    })
    assert.throws(() => children([{ title: "a", children: [{ title: 1 }] }]), {
      message: "Pass a string for argument `value.0.children.0.title`.",
    })
    assert.throws(() => unique(new Set([1n, 2]), new Set()), { code: "ERR_INVALID_ARG_TYPE" })
  })

  test(runtime + " uses transparent structs in sets, constants, generics and defaults", () => {
    const { fill, label, last, lastTitle, setup, sorted, timeout, unique } = api()
    assert.deepEqual(unique(new Set([1n, 2n]), new Set(["a", "b"])), [new Set([1n, 2n]), 2n])
    assert.deepEqual([...sorted([3n, 1n, 2n, 1n])], [1n, 2n, 3n])
    assert.equal(api().first_order, 1n)
    assert.equal(api().untitled, "untitled")
    const out = new Float64Array(2)
    fill(3n, 0.5, out)
    assert.deepEqual(out, Float64Array.of(1.5, 1.5))
    assert.equal(last([1n, 2n]), 2n)
    assert.equal(last([]), null)
    assert.equal(lastTitle(["a", "b"]), "b")
    assert.deepEqual(setup({ id: 1n }), { id: 1n, title: "none" })
    assert.deepEqual(setup({ id: 1n, title: "b" }), { id: 1n, title: "b" })
    assert.deepEqual([timeout(), timeout(undefined), timeout(5)], [30, 30, 5])
    assert.deepEqual([label(), label(1n), label(undefined, "b")], ["7 a", "1 a", "7 b"])
  })

  test(runtime + " uses transparent structs in enums and errors", () => {
    const { cancel, change, key } = api()
    for (const value of [5n, "five", null]) assert.equal(key(value), value)
    assert.throws(() => key(5), { code: "ERR_INVALID_ARG_TYPE" })
    for (const value of [
      { type: "Renamed", id: 1n, title: "b" },
      { type: "Removed", id: 2n },
    ])
      assert.deepEqual(change(value), value)
    assert.equal(cancel(2n), "done")
    assert.throws(() => cancel(0n), { code: "Unknown", value: 0n })
    assert.throws(() => cancel(1n), { code: "Closed", value: { id: 1n, by: "me" } })
  })

  test(runtime + " keeps JavaScript values in transparent structs", () => {
    const { anything, createReference, data, disposeReference, getReference, held, wide } = api()
    const value = {}
    assert.ok(anything(value).every((item) => item === value))
    const handle = createReference(value)
    assert.equal(getReference(held(handle)), value)
    disposeReference(handle)
    const same = (item) => item
    assert.equal(wide("a\ud800", same), "a\ud800")
    assert.deepEqual(data({ a: [1, null] }, same), { a: [1, null] })
  })

  test(runtime + " passes types that contain each other", () => {
    const { children, folder, link } = api()
    const leaf = { title: "leaf", children: [] }
    const root = { title: "root", children: [leaf, { title: "b", children: [leaf] }] }
    assert.deepEqual(folder(root), root)
    assert.deepEqual(children([root, leaf]), [root, leaf])
    const go = (next) => ({ type: "Go", id: 1n, next })
    for (const value of [null, go(null), go({ type: "Fork", left: go(null), right: null })])
      assert.deepEqual(link(value), value)
    const loop = { title: "loop", children: [] }
    loop.children.push(loop)
    assert.throws(() => folder(loop), {
      code: "ERR_OUT_OF_RANGE",
      message: "Pass a value with at most 512 levels for argument `value`.",
    })
  })

  test(runtime + " keeps functions and instances beside transparent structs", () => {
    const { Basket, OrderId, baskets, shelf } = api()
    assert.equal(OrderId.next(OrderId.new(4n)), 5n)
    const basket = new Basket(1n)
    basket.owner = 2n
    assert.equal(basket.owner, 2n)
    assert.deepEqual([...basket.add([1n, 2n]).add([3n])], [3n, 2n, 1n])
    assert.deepEqual(
      baskets([1n, 2n]).map((item) => [item instanceof Basket, item.owner]),
      [
        [true, 1n],
        [true, 2n],
      ],
    )
    assert.equal(shelf([], true), null)
    assert.equal(shelf([1n], false).more, null)
    const full = shelf([1n, 2n], true)
    assert.deepEqual(
      [...full.baskets, ...full.more].map((item) => item.owner),
      [1n, 2n, 1n, 2n],
    )
  })

  test(runtime + " checks a condition that reads a transparent struct", () => {
    const { UserId, code, greet, ship } = api()
    assert.equal(code("sku-5"), "sku-5")
    assert.equal(greet(UserId.new(5n)), "Hello 5")
    assert.equal(ship(1n, "a"), 1n)
    assert.throws(() => ship(0n, "a"), {
      code: "ERR_BLOOD_REQUIRES",
      message: "Call ship() only when `id.raw > 0u64`.",
    })
    assert.throws(() => ship(1n, ""), {
      message: "Call ship() only when `title.r#type.len > 0u64`.",
    })
  })

  test(runtime + " runs the documented example", () => {
    const { OrderId, containing } = api()
    const orders = [
      { id: 1n, products: [7n, 8n] },
      { id: 2n, products: [] },
      { id: 3n, products: [7n] },
    ]
    assert.deepEqual(containing(7n, orders), [1n, 3n])
    assert.equal(OrderId.parse(" #1042"), 1042n)
    assert.throws(() => OrderId.parse("#"), { message: "Expected a number such as #1042." })
  })
}

test("workers take and return transparent structs", async () => {
  const { ask, later, measure } = native
  assert.deepEqual(await later(5n, 2), [5n, 5n])
  await assert.rejects(async () => later(-1n, 2), { code: "ERR_OUT_OF_RANGE" })
  assert.equal(await ask(3n, async (id) => "n" + id), "n3")
  const data = Buffer.of(1, 2)
  const pending = measure(data, Float64Array.of(1, 2), Buffer.of(1, 2, 3))
  data[0] = 9
  assert.deepEqual(await pending, [Buffer.of(1, 2), 5n])
  assert.deepEqual(await measure(data, null, Buffer.of(1, 2, 3)), [Buffer.of(9, 2), 3n])
})

test("declarations name the value of a transparent struct", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  for (const text of [
    "/**\n * The number of an order.\n */\nexport type OrderId = bigint\n",
    "export type Title = string\n",
    "export type MaybeWords = string[] | null\n",
    "export type TwiceRows = Rows\n",
    "export type Hidden = Row\n",
    "export type Setup = Options\n",
    "/**\n * `Setup` as Blood returns it, with every field.\n * How to print it.\n */\nexport type $Setup = $Options\n",
    "export type Timeout = number\n",
    "/**\n * The code on the label.\n */\nexport type Sku = `sku-${number}`\n",
    '/**\n * A person.\n * Starts at 1.\n */\nexport type UserId = bigint & { readonly kind: "user" }\n',
    "export declare function code(value: Sku): Sku\n",
    "export type Key2 = OrderId | Title | null\n",
    "export type Children = Folder[]\n",
    "export type Link = Step | null\n",
    "export type Baskets = Basket[]\n",
    "export declare function setup(value: Setup): $Setup\n",
    "export declare function timeout(value?: Timeout): Timeout\n",
    "export declare function maybeKey(value: Key | null, none: MaybeKey): [Key | null, MaybeKey]\n",
    "export declare const first_order: OrderId\n",
  ])
    assert.ok(types.includes(text), text)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Basket, OrderId, UserId, baskets, children, code, containing, greet, later, setup } from "./native/index.js"
import type { Children, Order, Sku } from "./native/index.js"
import { instantiate } from "./web/index.js"
const id: OrderId = OrderId.parse("#5")
const orders: Order[] = [{ id, products: [7n] }]
const found: bigint[] = containing(7n, orders)
const many: Promise<OrderId[]> = later(id, 2)
const folders: Children = children([{ title: "a", children: [] }])
const title: string = setup({ id }).title
const owner: bigint | undefined = baskets(found)[0]?.owner
const next: IteratorResult<OrderId, undefined> = new Basket(1n).next()
const sku: Sku = code("sku-7")
const user: UserId = UserId.new(5n)
console.log(many, folders, title, owner, next, sku, greet(user))
const api = await instantiate(new ArrayBuffer(0))
const first: OrderId = api.OrderId.next(id)
// @ts-expect-error
containing("7", orders)
// @ts-expect-error
containing({ raw: first }, orders)
// @ts-expect-error
code("7")
// @ts-expect-error
greet(5n)
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("a transparent struct can be in another file", () => {
  const project = join(dir, "shop")
  mkdirSync(join(project, "src"), { recursive: true })
  const files = {
    "package.blood": 'Package { name: "shop", caps: [] }',
    "src/api.blood": `/// @js camelCase
namespace shop.api

pub struct Order { pub order_id: shop.ids.OrderId, pub code: Option<Sku> }
pub fn next(order: Order) -> shop.ids.OrderId {
    shop.ids.OrderId { raw_number: order.order_id.raw_number + 1u64 }
}
pub fn each(ids: Vec<shop.ids.OrderId>, visit: shop.ids.OrderId -> Sku) -> Vec<Sku> {
    [visit(id) for id in ids]
}
pub fn Sku.new(text: str) -> Sku { Sku { text: text.clone() } }
pub fn Sku.length(sku: Sku) -> u64 { sku.text.len }
`,
    "src/ids.blood": `namespace shop.ids
/// The number of an order.
/// @js transparent
pub struct OrderId { pub raw_number: u64 }
`,
    "src/sku.blood": "namespace shop.api\n/// @js transparent\npub struct Sku { pub text: str }\n",
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(project, name), text)
  const options = { entry: join(project, "src/api.blood"), outDir: join(project, "build") }
  const built = build(options)
  const { Sku, each, next } = require(built.binary)
  assert.equal(next({ orderId: 4n, code: "a" }), 5n)
  const ids = each([1n, 2n], (id) => "n" + id)
  assert.deepEqual(ids, ["n1", "n2"])
  assert.equal(Sku.new("a"), "a")
  assert.equal(Sku.length("abc"), 3n)
  const types = readFileSync(built.types, "utf8")
  for (const text of [
    "/**\n * The number of an order.\n */\nexport type OrderId = bigint\n",
    "export type Sku = string\n",
    "  orderId: OrderId\n  code: Sku | null\n",
  ])
    assert.ok(types.includes(text), text)
})

test("the order of the functions does not change a type", () => {
  const types = `namespace order
/// @js transparent
pub struct Children { pub items: Vec<Node> }
pub struct Node { pub links: Links, pub children: Children }
/// @js transparent
pub struct Links { pub all: Map<str, Link> }
/// @js transparent
pub struct Link { pub to: Option<Box<Node>> }
`
  const functions = ["Children", "Node", "Links", "Link"].map(
    (name) => `pub fn read${name}(value: ${name}) -> ${name} { value.clone() }\n`,
  )
  const ordered = (items) =>
    items.length
      ? items.flatMap((item, i) => ordered(items.toSpliced(i, 1)).map((rest) => [item, ...rest]))
      : [[]]
  const entry = join(dir, "order.blood")
  const write = (list) => {
    writeFileSync(entry, types + list.join(""))
    return generateTypes({ entry }).split("\n").sort()
  }
  const expected = write(functions)
  for (const line of [
    "export type Children = Node[]",
    "export type Links = { [key: string]: Link }",
    "export type Link = Node | null",
    "export interface Node {",
  ])
    assert.ok(expected.includes(line), line)
  const lists = ordered(functions)
  assert.equal(lists.length, 24)
  for (const list of lists) assert.deepEqual(write(list), expected)
})

test("mistakes with a transparent struct fail at their source line", () => {
  const one = "Use `@js transparent` on a public struct with one field."
  const itself =
    "Remove `@js transparent` from 'T'. A struct that contains itself needs an object in JavaScript."
  const hint = /^Use Option<T> with a scalar/
  const unseen = "Remove this line. JavaScript never sees the field of a transparent struct."
  const mark = "/// @js transparent\n"
  const counter = "pub struct C { n: u8 }\npub fn C.new() -> C { C { n: 1 } }\n"
  for (const [text, line, message] of [
    [mark + "pub enum T { A(u8) }\npub fn f(a: T) { }", 3, one],
    [mark + "pub type T = u8 where self > 0\npub fn f(a: T) { }", 3, one],
    ["/// @js transparent class\npub struct T { pub a: u8 }\npub fn f(a: T) { }", 3, one],
    [
      mark + "pub struct T { pub a: u8, pub b: u8 }\npub fn f(a: T) { }",
      3,
      "Use `@js transparent` on a struct with one field. 'T' has 2.",
    ],
    // Nothing uses this one.
    [
      mark + "pub struct T { pub a: u8, pub b: u8 }\npub fn f() { }",
      3,
      "Use `@js transparent` on a struct with one field. 'T' has 2.",
    ],
    [mark + "pub struct T { priv a: u8 }\npub fn f(a: T) { }", 3, /^Expose every field of 'T'/],
    [mark + "pub struct T {\n/// @js name=b\npub a: u8 }\npub fn f(a: T) { }", 4, unseen],
    [mark + "pub struct T { pub a: Vec<T> }\npub fn f(a: T) { }", 3, itself],
    [mark + "pub struct T { pub a: Option<Box<T>> }\npub fn f(a: T) { }", 3, itself],
    [
      mark +
        "pub struct T { pub a: Vec<U> }\n" +
        mark +
        "pub struct U { pub b: Vec<T> }\n" +
        "pub fn f(a: T) { }",
      3,
      itself,
    ],
    [
      mark + "pub struct T { pub a: (N, Vec<T>) }\npub struct N { pub t: T }\npub fn f(a: T) { }",
      3,
      itself,
    ],
    [
      mark + "pub struct T { pub a: Box<N> }\npub struct N { pub t: T }\npub fn f(a: N) { }",
      4,
      /^Recursive type 'N' has no end\./,
    ],
    [
      mark + "pub struct T { pub a: Box<N> }\npub struct N { pub t: T }\npub fn f(a: T) { }",
      4,
      /^Recursive type 'N' has no end\./,
    ],
    [mark + "pub struct T { pub a: Option<u8> }\npub fn f(a: Option<T>) { }", 4, hint],
    [mark + "pub struct T { pub a: std.json.Value }\npub fn f() -> Option<T> { }", 4, hint],
    [
      "/// @js union\npub enum U { A(u8), B }\n" +
        mark +
        "pub struct T { pub a: U }\npub fn f(a: Option<T>) { }",
      6,
      "Remove Option from this untagged union. Use an empty variant for null.",
    ],
    [
      mark +
        "pub struct T { pub a: u8 }\n/// @js union\npub enum U { A(u16), B(T) }\npub fn f(a: U) { }",
      5,
      /^Use a distinct JavaScript type for 'U\.B' in this union\./,
    ],
    [
      mark + "pub struct T { pub a: Vec<u8> }\npub fn f(a: Set<T>) { }",
      4,
      "Use a scalar, string or fieldless enum in a set.",
    ],
    [
      mark + "pub struct T { pub a: (u8, u8) }\n/// @js const\npub const A: T = T { a: (1, 2) }",
      5,
      "Use a scalar, string or fieldless enum for an exported constant.",
    ],
    [
      counter + mark + "pub struct T { pub c: C }\npub fn f() -> T { T { c: C.new() } }",
      5,
      "Return 'C' instead of 'T'. JavaScript only holds a handle for an instance.",
    ],
    [
      counter +
        mark +
        "pub struct T { pub c: Vec<C> }\npub fn g() -> T { T { c: [] } }\npub fn f(a: T) { }",
      7,
      "'T' contains an instance of 'C'. Use it only in a result.",
    ],
    [
      "/// @js opaque\npub struct JSValue { pub slot: u64 }\n" +
        mark +
        "pub struct T { pub a: JSValue }\npub fn f(a: T = T { a: JSValue { slot: 0 } }) { }",
      6,
      "Remove the default of 'a'. Only JavaScript can supply this value.",
    ],
    [
      mark + "pub struct T { pub a: Vec<u8> }\npub fn f(move a: T) { }",
      4,
      /^Use `move` on a numeric vector/,
    ],
    [
      mark + "pub struct T { pub a: str }\npub fn f(a: T, mut b: [u8]) { }",
      4,
      "Use only scalar and slice arguments alongside a mutable slice.",
    ],
    ["/// @js wrapped\npub struct T { pub a: u8 }\npub fn f(a: T) { }", 2, /`@js transparent` for/],
  ])
    assert.throws(
      () => parseModule("namespace bad\n" + text, "bad.blood"),
      (error) => {
        const [, at, found] = /^bad\.blood:(\d+):\d+: (.*)$/s.exec(error.message)
        assert.equal(Number(at), line, error.message)
        if (typeof message === "string") assert.equal(found, message)
        else assert.match(found, message)
        return true
      },
      text,
    )
})
