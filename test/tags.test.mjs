import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-tags-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  `/// @js camelCase
namespace tags

/// @js opaque
@derive(Copy)
pub struct JSValue { pub slot: u64 }
/// @js date
@derive(Copy)
pub struct JSDate { pub milliseconds: i64 }

/// A message of a chat.
/// @js tag=type name=Message
pub enum Packet {
    /// Enter a room.
    /// @js name=join
    Join { room: str, user_name: Option<str> },
    /// @js name=text
    Text {
        /// The text itself.
        body: str,
        /// @js name=sent-at
        sent_at: JSDate,
        labels: Set<str>,
        /// @js type \`#\${string}\`
        color: str,
        data: JSValue,
    },
    /// @js name=bye
    Bye,
}
pub struct Point { pub x: i16, pub y: i16 = 2 }
/// @js tag=@kind
pub enum Node {
    Leaf,
    Value(i32),
    Pair(Node, Node),
    Place(Point),
    Branch { left: Node, value: str },
    Next { node: Option<Node> },
}
/// @js union
pub enum Choice { Text(str), Packet(Packet), None }
/// @js portable
pub struct Chat { priv last: Packet, priv count: u32 }
/// @js tag=found
pub enum Search { No, Yes { chat: Chat, all: Vec<Chat> } }
/// @js error
@derive(Show)
pub enum Problem { Refused { by: u32, why: Reason } }
/// @js tag=is
@derive(Show)
pub enum Reason { Full { size: u8 }, Closed }

pub fn packet(value: Packet) -> Packet { value.clone() }
pub fn maybe(value: Option<Packet>) -> Option<Packet> { value.clone() }
pub fn packets(value: Vec<Packet>) -> Vec<Packet> { value.clone() }
pub fn rooms(value: Map<str, (Packet, i32)>) -> Map<str, (Packet, i32)> { value.clone() }
pub fn choose(value: Choice) -> Choice { value.clone() }
pub fn node(value: Node) -> Node { value.clone() }
pub fn place(value: Node) -> Option<Point> {
    match value { .Place(point) => .Some(point.clone()), _ => .None }
}
/// @js async
pub fn later(value: Packet, rest: Vec<Packet>) -> (Packet, u64) { (value.clone(), rest.len()) }
pub fn reply(value: Packet, answer: (Packet, Vec<Packet>) -> Packet) -> Packet {
    let all = Vec.new<Packet>()
    all.push(value.clone())
    answer(value, all)
}
pub fn enter(size: u8) -> Result<u8, Problem> {
    if size == 0u8 { return .Err(.Refused { by: 1u32, why: .Closed }) }
    if size > 9u8 { return .Err(.Refused { by: 2u32, why: .Full { size: size } }) }
    .Ok(size)
}
pub fn deep(levels: u32) -> Node {
    let out: Node = .Leaf
    for i in 1u32..levels { out = .Branch { left: move out, value: "" } }
    out
}

pub fn Chat.new(first: Packet) -> Chat { Chat { last: first.clone(), count: 1u32 } }
/// @js get name=last
pub fn Chat.last(chat: Chat) -> Packet { chat.last.clone() }
/// @js set name=last
pub fn Chat.set_last(mut chat: Chat, value: Packet) {
    chat.last = value.clone()
    chat.count += 1u32
}
/// @js iterator
pub fn Chat.next(mut chat: Chat) -> Option<Packet> {
    if chat.count == 0u32 { return .None }
    chat.count -= 1u32
    .Some(chat.last.clone())
}
pub fn find(room: str) -> Search {
    if room == "" { return .No }
    let all = Vec.new<Chat>()
    all.push(Chat.new(.Bye))
    .Yes { chat: Chat.new(.Join { room: room.clone(), user_name: .None }), all: move all }
}
` +
  readFileSync(new URL("../examples/drawing.blood", import.meta.url), "utf8").replace(
    /^namespace \w+\s*/,
    "",
  )
const entry = join(dir, "tags.blood")
writeFileSync(entry, source)
let native, web, output, load
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source.replace(/^\/\/\/ @js async\n/gm, ""))
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  load = () => instantiate(readFileSync(wasm.binary))
  web = await load()
})

const joined = { type: "join", room: "ሰላም", userName: null }
const bye = { type: "bye" }
function message(data = Symbol()) {
  const sent = new Date(42)
  return {
    type: "text",
    body: "a\0",
    "sent-at": sent,
    labels: new Set(["x", "y"]),
    color: "#fff",
    data,
  }
}
const leaf = { "@kind": "Leaf" }
const branch = (left) => ({ "@kind": "Branch", left, value: "" })

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)
  // A callback that fails closes its WebAssembly instance.
  const fresh = () => (runtime === "native" ? native : load())

  test(runtime + " variants have their fields beside the tag", () => {
    const { choose, maybe, packet, packets, rooms } = api()
    const all = [joined, message(), message({}), bye, { ...joined, userName: "Abebe" }]
    for (const value of all) {
      assert.deepEqual(packet(value), value)
      assert.deepEqual(maybe(value), value)
      assert.deepEqual(choose(value), value)
      assert.deepEqual(Object.keys(packet(value)), Object.keys(value))
      assert.deepEqual(Object.keys(packets([value])[0]), Object.keys(value))
    }
    assert.deepEqual(packets(all), all)
    assert.deepEqual(rooms({ a: [message(1), 3], "": [bye, -1] }), {
      a: [message(1), 3],
      "": [bye, -1],
    })
    for (const value of [null, "text"]) assert.equal(choose(value), value)
    assert.equal(maybe(null), null)
  })

  test(runtime + " data in parentheses stays in a value", () => {
    const { node, place } = api()
    const pair = { "@kind": "Pair", value: [leaf, { "@kind": "Value", value: -3 }] }
    for (const value of [
      leaf,
      pair,
      { "@kind": "Branch", left: pair, value: "v" },
      { "@kind": "Next", node: null },
      { "@kind": "Next", node: pair },
      { "@kind": "Place", value: { x: 1, y: 3 } },
    ])
      assert.deepEqual(node(value), value)
    assert.deepEqual(place({ "@kind": "Place", value: { x: 1 } }), { x: 1, y: 2 })
    assert.equal(place(pair), null)
  })

  test(runtime + " callbacks, errors, classes and workers use the tag", async () => {
    const { Chat, enter, find, later, reply } = api()
    const sent = message()
    const calls = []
    const answer = reply(sent, (...args) => {
      calls.push(args)
      return { ...joined, room: "b" }
    })
    assert.deepEqual(answer, { ...joined, room: "b" })
    assert.deepEqual(calls, [[sent, [sent]]])
    assert.deepEqual(await later(sent, [bye, sent]), [sent, 2n])
    assert.equal(enter(3), 3)
    for (const [size, value] of [
      [0, { by: 1, why: { is: "Closed" } }],
      [30, { by: 2, why: { is: "Full", size: 30 } }],
    ])
      assert.throws(() => enter(size), { code: "Refused", value })

    const chat = new Chat(bye)
    chat.last = joined
    assert.deepEqual(chat.last, joined)
    assert.deepEqual([...chat], [joined, joined])
    assert.deepEqual(find(""), { found: "No" })
    const { found, chat: first, all } = find("a")
    assert.equal(found, "Yes")
    assert.deepEqual(first.last, { ...joined, room: "a" })
    assert.deepEqual(
      all.map((chat) => chat.last),
      [bye],
    )
    for (const instance of [chat, first, ...all]) {
      assert.ok(instance instanceof Chat)
      instance.dispose()
    }
  })

  test(runtime + " names the property that is wrong", async () => {
    const { choose, node, packet, packets } = api()
    const { reply } = await fresh()
    const wrong = { code: "ERR_INVALID_ARG_TYPE" }
    for (const [value, path, expected, code] of [
      [{}, ".type", "an own property"],
      [{ tag: "bye" }, ".type", "an own property"],
      [Object.create(bye), ".type", "an own property"],
      [{ type: 1 }, ".type", "a string"],
      [{ type: "Join" }, ".type", "a declared enum variant", "ERR_OUT_OF_RANGE"],
      [{ type: "join", room: "a" }, ".userName", "an own property"],
      [{ type: "join", value: joined }, ".room", "an own property"],
      [{ ...joined, room: 1 }, ".room", "a string"],
      [{ ...message(), "sent-at": 1 }, ".sent-at", "a Date"],
      [[bye], "", "an object"],
      [null, "", "an object"],
    ]) {
      const error = (path) => ({
        code: code ?? wrong.code,
        message: `Pass ${expected} for argument \`${path}\`.`,
      })
      assert.throws(() => packet(value), error("value" + path))
      assert.throws(() => packets([bye, value]), error("value.1" + path))
    }
    // As in a record, other properties do no harm.
    assert.deepEqual(packet({ ...bye, value: 1, room: 2 }), bye)
    // Another variant of this enum has a value, so it can be a mistake here.
    for (const value of [
      { ...leaf, value: 1 },
      { "@kind": "Pair" },
      { "@kind": "Value", value: "1" },
    ])
      assert.throws(() => node(value), wrong)
    assert.throws(() => node({ "@kind": "Next", node: branch({ "@kind": "Value" }) }), {
      message: "Pass an own property for argument `value.node.left.value`.",
    })
    assert.throws(() => choose({ type: "join", room: "" }), wrong)
    assert.throws(() => reply(bye, () => ({ type: "join" })), {
      message: "Pass an own property for argument `callback result.room`.",
    })

    const reads = []
    const read = (name, value) => ({ get: () => (reads.push(name), value), enumerable: true })
    const value = Object.defineProperties(
      {},
      { userName: read("userName", "b"), room: read("room", "a"), type: read("type", "join") },
    )
    assert.deepEqual(packet(value), { type: "join", room: "a", userName: "b" })
    assert.deepEqual(packets([value])[0], { type: "join", room: "a", userName: "b" })
    assert.deepEqual(reads, ["type", "room", "userName", "type", "room", "userName"])
  })

  test(runtime + " the tag and the fields are one level of a tree", () => {
    const { deep, node } = api()
    const nest = (levels) => {
      let value = leaf
      for (let i = 1; i < levels; i++) value = branch(value)
      return value
    }
    assert.deepEqual(deep(512), nest(512))
    assert.deepEqual(node(nest(512)), nest(512))
    assert.throws(() => deep(513), { code: "ERR_BLOOD_RESULT" })
    assert.throws(() => node(nest(513)), { code: "ERR_OUT_OF_RANGE" })
    let pairs = leaf
    for (let i = 0; i < 255; i++) pairs = { "@kind": "Pair", value: [pairs, leaf] }
    assert.deepEqual(node(pairs), pairs)
    assert.throws(() => node({ "@kind": "Pair", value: [pairs, { ...pairs }] }), {
      code: "ERR_OUT_OF_RANGE",
    })
  })

  test(runtime + " runs the documented example", () => {
    const { bounds, svg } = api()
    const circle = { type: "circle", x: 10, y: 10, radius: 4.5 }
    const rect = { type: "rect", x: 5.5, y: 5.5, width: 9, height: 9 }
    assert.deepEqual(bounds(circle), rect)
    assert.deepEqual(bounds(rect), rect)
    assert.match(
      svg([circle, rect]),
      /^<svg [^>]+><circle cx="10.0" [^>]+><rect x="5.5" [^>]+><\/svg>$/,
    )
  })
}

test("declarations narrow a variant by its tag", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  assert.ok(
    types.includes('export type Reason = { is: "Full"; size: number } | { is: "Closed" }\n'),
  )
  assert.ok(
    types.includes('{ "@kind": "Leaf"; value?: never } | { "@kind": "Value"; value: number }'),
  )
  assert.match(
    types,
    /\{\n {2}type: "text"\n {2}\/\*\*\n {3}\* The text itself\.\n {3}\*\/\n {2}body: string\n/,
  )
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { bounds, choose, enter, find, node, packet, type Message, type Node, type Problem, type Shape } from "./native/index.js"
import { instantiate } from "./web/index.js"
function area(shape: Shape): number {
  switch (shape.type) {
    case "circle": return Math.PI * shape.radius ** 2
    case "rect": return shape.width * shape.height
  }
}
const size: number = area(bounds({ type: "circle", x: 0, y: 0, radius: 2 }))
function text(message: Message): string {
  if (message.type === "text") {
    const color: \`#\${string}\` = message.color
    return color + message.body + message["sent-at"].getTime()
  }
  return message.type === "join" ? message.room + (message.userName ?? "") : message.type
}
const chosen = choose({ type: "bye" })
if (chosen && typeof chosen === "object") text(chosen)
function count(value: Node): number {
  switch (value["@kind"]) {
    case "Leaf": return 0
    case "Value": return value.value
    case "Pair": return count(value.value[0]) + count(value.value[1])
    case "Place": return value.value.x
    case "Branch": return count(value.left) + value.value.length
    case "Next": return value.node ? count(value.node) : 0
  }
}
count(node({ "@kind": "Next", node: { "@kind": "Leaf" } }))
const result = find("a")
if (result.found === "Yes") text(result.chat.last)
try { enter(0) } catch (error) {
  const why = (error as Problem).value.why
  const full: number = why.is === "Full" ? why.size : 0
}
const web = await instantiate(new Uint8Array())
const same: Message = web.packet(packet({ type: "join", room: "a", userName: null }))
// @ts-expect-error The fields belong to another variant.
packet({ type: "bye", room: "a" })
// @ts-expect-error A field is missing.
packet({ type: "join", room: "a" })
// @ts-expect-error The tag has another name.
packet({ tag: "bye" })
// @ts-expect-error This variant carries no value.
node({ "@kind": "Leaf", value: 1 })
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("mistakes with a tag fail at their source line", () => {
  const once =
    "Use `/// @js tag=type` once, on a public enum with data. Only `name=` and `case=` can stand beside it."
  const taken = "Rename 'type' in 'E.A'. The tag of this enum is the same property."
  for (const [text, line, message] of [
    ["/// @js tag=type\npub struct S { pub a: u8 }\npub fn f(s: S) { }", 2, once],
    ["/// @js tag=type tag=kind\npub enum E { A(u8) }\npub fn f(e: E) { }", 2, once],
    ["/// @js tag=type\n/// @js tag=type\npub enum E { A(u8) }\npub fn f(e: E) { }", 2, once],
    ["/// @js tag=\npub enum E { A(u8) }\npub fn f(e: E) { }", 2, once],
    ["/// @js tag=a,b\npub enum E { A(u8) }\npub fn f(e: E) { }", 2, once],
    ["/// @js tag=__proto__\npub enum E { A(u8) }\npub fn f(e: E) { }", 2, once],
    ["/// @js union tag=type\npub enum E { A(u8), B(str) }\npub fn f(e: E) { }", 2, once],
    ["/// @js error tag=type\npub enum E { A(u8) }\npub fn f() -> Result<u8, E> { }", 2, once],
    ["/// @js enum tag=type\npub enum E { A, B }\npub fn f(e: E) { }", 2, once],
    [
      "/// @js tag=type\npub enum E { A, B }\npub fn f(e: E) { }",
      3,
      "Remove `tag=`. JavaScript uses the names of 'E' as text.",
    ],
    [
      "/// @js tag=type\npub enum E {\n  B,\n  A { a: u8,\n  type: u8 },\n}\npub fn f() { }",
      6,
      taken,
    ],
    [
      "/// @js tag=type\npub enum E {\n  A {\n  /// @js name=type\n  kind: u8 },\n}\npub fn f(e: E) { }",
      6,
      taken,
    ],
    [
      "/// @js tag=value\npub enum E {\n  A { a: u8 },\n  B(u8),\n}\npub fn f(e: E) { }",
      5,
      "Choose another tag for 'E'. Data in parentheses already uses the property 'value'.",
    ],
  ])
    assert.throws(
      () => parseModule("namespace bad\n" + text, "bad.blood"),
      (error) => {
        assert.equal(
          error.message.replace(/^(bad\.blood:\d+):\d+: /, "$1: "),
          `bad.blood:${line}: ${message}`,
        )
        return true
      },
    )
  const camel =
    "/// @js camelCase\nnamespace bad\n/// @js tag=sentAt\npub enum E { A { sent_at: u8 } }\n"
  assert.throws(
    () => parseModule(camel + "pub fn f(e: E) { }", "bad.blood"),
    /Rename 'sentAt' in 'E\.A'/,
  )
  const named = parseModule(
    "namespace ok\n/// @js tag=value name=Other\npub enum E { A { a: u8 }, B }\npub fn f(e: E) { }",
  )
  const { name, tag, variants } = named.functions[0].params[0].type
  assert.deepEqual([name, tag, variants.every((variant) => variant.flat)], ["Other", "value", true])
})
