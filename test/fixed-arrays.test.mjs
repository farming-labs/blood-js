import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-fixed-arrays-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const example = readFileSync(new URL("../examples/signing.blood", import.meta.url), "utf8")
const object = { kept: true }
const leaf = { at: Float64Array.of(1, 2), next: null }
// The type of an item, and an array of two items that arrives unchanged.
const items = {
  i8: ["i8", Int8Array.of(-128, 127)],
  u8: ["u8", Buffer.of(0, 255)],
  i16: ["i16", Int16Array.of(-32768, 32767)],
  u16: ["u16", Uint16Array.of(0, 65535)],
  i32: ["i32", Int32Array.of(-(2 ** 31), 2 ** 31 - 1)],
  u32: ["u32", Uint32Array.of(0, 2 ** 32 - 1)],
  i64: ["i64", BigInt64Array.of(-(2n ** 63n), 2n ** 63n - 1n)],
  u64: ["u64", BigUint64Array.of(0n, 2n ** 64n - 1n)],
  f32: ["f32", Float32Array.of(-0, Infinity)],
  f64: ["f64", Float64Array.of(NaN, 1.5)],
  flag: ["bool", [true, false]],
  text: ["str", ["", "ሰላም\0"]],
  units: ["UTF16String", ["\ud800", "海"]],
  json: ["std.json.Value", [{ a: [1, null] }, "x"]],
  date: ["JSDate", [new Date(-5), new Date(0)]],
  value: ["JSValue", [object, 5]],
  side: ["Side", ["Left", "Right"]],
  port: ["Port", [1024, 65535]],
  maybe: ["Option<u32>", [null, 7]],
  words: ["Vec<str>", [["a", "b"], []]],
  bytes: ["Vec<u8>", [Buffer.of(1), Buffer.of()]],
  table: ["Map<str, u32>", [{ a: 1 }, {}]],
  row: [
    "Row",
    [
      { id: 1, name: "a" },
      { id: 2, name: "" },
    ],
  ],
  pair: [
    "(u32, str)",
    [
      [1, "a"],
      [2, "b"],
    ],
  ],
  event: ["Event", [{ tag: "Idle" }, { tag: "Moved", value: [Uint32Array.of(3, 4), "x"] }]],
  key: ["Key", [1, Buffer.of(1, 2, 3)]],
  grid: ["[f64; 3]", [Float64Array.of(1, 2, 3), Float64Array.of(4, 5, 6)]],
  corner: ["[str; 1]", [["a"], ["b"]]],
  boxed: ["Box<u32>", [1, 2]],
  node: ["Node", [leaf, { at: Float64Array.of(3, 4), next: [leaf, leaf] }]],
}
const names = Object.keys(items)
const forms = ([name, [type]]) => `
pub fn ${name}(items: [${type}; 2]) -> [${type}; 2] { items.clone() }
pub fn ${name}Option(items: Option<[${type}; 2]>) -> Option<[${type}; 2]> { items.clone() }
pub fn ${name}Rows(items: Vec<[${type}; 2]>) -> Vec<[${type}; 2]> { items.clone() }
pub fn ${name}Map(items: Map<str, [${type}; 2]>) -> Map<str, [${type}; 2]> { items.clone() }
pub fn ${name}Box(items: Box<[${type}; 2]>) -> Option<Box<[${type}; 2]>> { .Some(items.clone()) }
pub fn ${name}Pair(items: ([${type}; 2], u8)) -> ([${type}; 2], u8) { items.clone() }
pub fn ${name}Call(items: [${type}; 2], f: [${type}; 2] -> [${type}; 2]) -> [${type}; 2] { f(items) }
/// @js async
pub fn ${name}Later(items: [${type}; 2], more: Option<[${type}; 2]>) -> ([${type}; 2], Option<[${type}; 2]>) {
    (items.clone(), more.clone())
}`
const source = `${example}
/// @js date
pub struct JSDate { pub milliseconds: i64 }
/// @js opaque
pub struct JSValue { pub slot: u64 }
/// @js utf16
pub struct UTF16String { pub units: Vec<u16> }
pub enum Side { Left, Right }
pub type Port = u16 where self >= 1024
pub struct Row { pub id: u32, pub name: str }
pub enum Event { Idle, Moved([u32; 2], str) }
/// @js union
pub enum Key { Id(u32), Bytes([u8; 3]) }
pub struct Node { pub at: [f64; 2], pub next: Option<Box<[Node; 2]>> }
${Object.entries(items).map(forms).join("\n")}

pub struct Frame {
    pub size: [u32; 2] = [640, 480],
    pub names: [str; 0x2] = ["a", "b"],
    pub scale: Option<[f32; 2u32]> = .None,
}
pub fn frame(of: Frame) -> Frame { of.clone() }
pub fn defaults(size: [u32; 2] = [640, 480], key: [u8; 4] = [7; 4], names: [str; 2] = ["a", "b"]) -> Frame {
    Frame { size: [size[0], key[3].to_u32()], names: names.clone() }
}
/// @js types=[f64;2] name=firstPoint
/// @js types=[str;2] name=firstNames
/// @js types=Vec<[u8;2]> name=firstBytes
pub fn first<T: Clone>(items: Vec<T>) -> Option<T> {
    if items.len() > 0 { .Some(items[0].clone()) } else { .None }
}
pub fn scale(mut out: [f64], by: [f64; 2]) { for i in 0u64..out.len { out[i] *= by[i % 2] } }
/// @js external
pub fn select(data: [f64], other: [f64; 3], both: bool) -> [f64] { if both { data } else { other } }
pub fn checked(key: [u8; 2], names: [str; 2]) -> u8 requires key[0] > 0 && names[1] != "" { key[1] }

/// @js error
@derive(Show)
pub enum Fault { Checksum { found: [u8; 2], names: [str; 2] } }
pub fn digest(ok: bool) -> Result<[u8; 2], Fault> {
    if ok { .Ok([1, 2]) } else { .Err(.Checksum { found: [3, 4], names: ["a", "b"] }) }
}

pub struct Counter { priv n: u32 }
pub fn Counter.new(n: u32) -> Counter { Counter { n: n } }
/// @js get name=n
pub fn Counter.read(counter: Counter) -> u32 { counter.n }
pub fn counters() -> [Counter; 2] { [Counter { n: 1 }, Counter { n: 2 }] }
pub struct Team { pub members: [Counter; 2], pub spare: [Option<Counter>; 2] }
pub fn teams() -> Vec<Team> { [Team { members: counters(), spare: [.None, .Some(Counter { n: 3 })] }] }

pub struct Camera { priv at: [f64; 3], priv left: u32 }
pub fn Camera.new(at: [f64; 3] = [0.0, 0.0, 5.0]) -> Camera { Camera { at: at, left: 2 } }
/// @js get name=at
pub fn Camera.read(camera: Camera) -> [f64; 3] { camera.at }
/// @js set name=at
pub fn Camera.write(mut camera: Camera, at: [f64; 3]) { camera.at = at }
/// @js iterator
pub fn Camera.next(mut camera: Camera) -> Option<[f64; 3]> {
    if camera.left == 0 { return .None }
    camera.left -= 1
    camera.at[0] += 1.0
    .Some(camera.at)
}

pub struct Long { pub name: str, pub id: u64 }
pub struct Deep { pub at: [f64; 64], pub next: Vec<Deep> }
pub fn sum(a: [f64; 4096], b: [f64; 4096], c: [f64; 4096]) -> [f64; 4096] {
    let out = [0f64; 4096]
    for i in 0u64..4096u64 { out[i] = a[i] + b[i] + c[i] }
    out
}
pub fn long(items: [Long; 1024]) -> [Long; 1024] { items.clone() }
pub fn flags(items: [bool; 32768]) -> [bool; 32768] { items }
pub fn deep(item: Deep) -> Deep { item.clone() }
`
const entry = join(dir, "arrays.blood")
writeFileSync(entry, source)

let native, web, output, wasm
const load = async () =>
  (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(webEntry, source.replace(/^\/\/\/ @js async\n/gm, ""))
  wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web") })
  web = await load()
})

// Node returns a Buffer for `[u8; N]`, and a browser a Uint8Array.
function plain(value) {
  if (Buffer.isBuffer(value)) return Uint8Array.from(value)
  if (Array.isArray(value)) return value.map(plain)
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value
  return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, plain(part)]))
}
const same = (value, expected) => assert.deepStrictEqual(plain(value), plain(expected))
const wrong = (kind, size, path) => ({
  name: "RangeError",
  code: "ERR_OUT_OF_RANGE",
  message: `Pass ${kind} with ${size} element${size === 1 ? "" : "s"} for argument \`${path}\`.`,
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " keys and signatures have their exact length", () => {
    const { fingerprint, publicKey, sign: signBytes, verify: verifyBytes } = api()
    const seed = new Uint8Array(32).fill(7)
    const message = Buffer.from("ship it")
    const head = Buffer.from("302e020100300506032b657004220420", "hex")
    const secret = createPrivateKey({
      key: Buffer.concat([head, seed]),
      format: "der",
      type: "pkcs8",
    })
    const known = createPublicKey(secret)
    const key = publicKey(seed)
    same(key, known.export({ format: "der", type: "spki" }).subarray(-32))
    const signature = signBytes(seed, message)
    same(signature, sign(null, message, secret))
    assert.ok(verify(null, message, known, signature))
    assert.equal(verifyBytes(key, message, signature), true)
    assert.equal(verifyBytes(key, Buffer.from("ship"), signature), false)
    const digest = createHash("sha256").update(key).digest("hex")
    assert.deepEqual(fingerprint(key), digest.slice(0, 16).match(/.{4}/g))
    for (const size of [0, 31, 33])
      assert.throws(
        () => signBytes(new Uint8Array(size), message),
        wrong("a Uint8Array", 32, "seed"),
      )
    assert.throws(
      () => verifyBytes(key, message, signature.subarray(1)),
      wrong("a Uint8Array", 64, "signature"),
    )
    assert.throws(() => signBytes([...seed], message), {
      name: "TypeError",
      message: "Pass a Uint8Array for argument `seed`.",
    })
  })

  test(runtime + " arrays of every type arrive unchanged", () => {
    for (const name of names) {
      const value = items[name][1]
      const call = (form, input) => api()[name + form](input)
      same(call("", value), value)
      same(call("Option", value), value)
      assert.equal(call("Option", null), null)
      same(call("Rows", [value, value]), [value, value])
      assert.deepEqual(call("Rows", []), [])
      same(call("Map", { b: value, a: value }), { b: value, a: value })
      same(call("Box", value), value)
      same(call("Pair", [value, 1]), [value, 1])
      let seen
      const answer = api()[name + "Call"](value, (input) => ((seen = input), value))
      same(seen, value)
      same(answer, value)
    }
    assert.equal(api().value([object, null])[0], object)
    const numbers = Float64Array.of(1, 2)
    const copy = api().f64(numbers)
    copy[0] = 9
    assert.deepEqual([...numbers], [1, 2])
    same(api().f64(new Float64Array([0, 1, 2, 3]).subarray(1, 3)), numbers)
  })

  test(runtime + " another length is an error in every position", () => {
    for (const name of names) {
      const value = items[name][1]
      const numeric = ArrayBuffer.isView(value)
      const ctor = Buffer.isBuffer(value) ? "Uint8Array" : value.constructor.name
      const kind = numeric ? "a " + ctor : "an array"
      const longer = numeric ? new value.constructor([...value, value[0]]) : [...value, value[0]]
      for (const other of [value.slice(0, 1), value.slice(0, 0), longer]) {
        const check = (form, input, path) =>
          assert.throws(() => api()[name + form](input), wrong(kind, 2, "items" + path))
        check("", other, "")
        check("Option", other, "")
        check("Rows", [value, other], ".1")
        check("Map", { a: value, b: other }, ".b")
        check("Box", other, "")
        check("Pair", [other, 1], ".0")
      }
      const expected = { code: "ERR_INVALID_ARG_TYPE", name: "TypeError" }
      for (const other of [undefined, {}, "ab", numeric ? [...value] : new Uint8Array(2)])
        assert.throws(() => api()[name](other), expected, name)
    }
    const { corner, event, grid, key, node, text } = api()
    assert.throws(
      () => grid([new Float64Array(3), new Float64Array(2)]),
      wrong("a Float64Array", 3, "items.1"),
    )
    assert.throws(() => corner([["a"], []]), wrong("an array", 1, "items.1"))
    const moved = (size) => [{ tag: "Idle" }, { tag: "Moved", value: [new Uint32Array(size), ""] }]
    assert.throws(() => event(moved(1)), wrong("a Uint32Array", 2, "items.1.value.0"))
    assert.throws(() => key([1, new Uint8Array(2)]), wrong("a Uint8Array", 3, "items.1"))
    assert.throws(
      () => node([leaf, { ...leaf, next: [leaf] }]),
      wrong("an array", 2, "items.1.next"),
    )
    // The length is only right until the first item is read.
    const shrinking = ["a", "b"]
    Object.defineProperty(shrinking, 0, { get: () => ((shrinking.length = 1), "a") })
    assert.throws(() => text(shrinking), { code: "ERR_INVALID_ARG_TYPE" })
    // eslint-disable-next-line no-sparse-arrays
    assert.throws(() => text([, "b"]), { code: "ERR_INVALID_ARG_TYPE" })
    same(text(["a", "b"]), ["a", "b"])
  })

  test(runtime + " a callback has to answer with the same length", async () => {
    for (const name of names) {
      const value = items[name][1]
      const kind = ArrayBuffer.isView(value)
        ? "a " + (Buffer.isBuffer(value) ? "Uint8Array" : value.constructor.name)
        : "an array"
      // An error in a callback ends a WebAssembly instance.
      const api = runtime === "native" ? native : await load()
      assert.throws(
        () => api[name + "Call"](value, (input) => input.slice(1)),
        wrong(kind, 2, "callback result"),
      )
    }
  })

  test(runtime + " defaults, generics and mutable slices take arrays", () => {
    const { checked, defaults, digest, firstBytes, firstNames, firstPoint, frame, scale, select } =
      api()
    const size = Uint32Array.of(640, 480)
    same(frame({}), { size, names: ["a", "b"], scale: null })
    const full = { size: Uint32Array.of(1, 2), names: ["c", "d"], scale: Float32Array.of(0.5, 2) }
    same(frame(full), full)
    assert.throws(() => frame({ size: new Uint32Array(3) }), wrong("a Uint32Array", 2, "of.size"))
    same(defaults(), { size: Uint32Array.of(640, 7), names: ["a", "b"], scale: null })
    same(defaults(size, Buffer.of(1, 2, 3, 4), ["c", "d"]), {
      size: Uint32Array.of(640, 4),
      names: ["c", "d"],
      scale: null,
    })
    assert.throws(() => defaults(undefined, Buffer.of(1)), wrong("a Uint8Array", 4, "key"))
    same(firstPoint([Float64Array.of(1, 2)]), Float64Array.of(1, 2))
    same(firstNames([["a", "b"]]), ["a", "b"])
    same(firstBytes([[Buffer.of(1, 2), Buffer.of(3, 4)]]), [Buffer.of(1, 2), Buffer.of(3, 4)])
    assert.equal(firstNames([]), null)
    const out = Float64Array.of(1, 2, 3)
    scale(out, Float64Array.of(2, 3))
    assert.deepEqual([...out], [2, 6, 6])
    assert.throws(() => scale(out, Float64Array.of(2)), wrong("a Float64Array", 2, "by"))
    assert.deepEqual([...out], [2, 6, 6])
    // The result can be a view of an array, which ends with the call.
    const views = [out, Float64Array.of(7, 8, 9)]
    for (const both of [true, false])
      for (let i = 0; i < 20; i++)
        assert.deepEqual([...select(...views, both)], [...views[both ? 0 : 1]])
    assert.equal(checked(Buffer.of(1, 2), ["a", "b"]), 2)
    for (const args of [
      [Buffer.of(0, 2), ["a", "b"]],
      [Buffer.of(1, 2), ["a", ""]],
    ])
      assert.throws(() => checked(...args), { code: "ERR_BLOOD_REQUIRES" })
    same(digest(true), Buffer.of(1, 2))
    assert.throws(
      () => digest(false),
      (error) => {
        assert.equal(error.code, "Checksum")
        same(error.value, { found: Buffer.of(3, 4), names: ["a", "b"] })
        return true
      },
    )
  })

  test(runtime + " instances fit into arrays, and arrays into instances", () => {
    const { Camera, Counter, counters, teams } = api()
    const [a, b] = counters()
    assert.ok(a instanceof Counter && b instanceof Counter)
    assert.deepEqual([a.n, b.n], [1, 2])
    const [{ members, spare }] = teams()
    assert.deepEqual(
      [...members, ...spare].map((c) => c && c.n),
      [1, 2, null, 3],
    )
    for (const counter of [a, b, ...members, spare[1]]) counter.dispose()
    const camera = new Camera()
    same(camera.at, Float64Array.of(0, 0, 5))
    camera.at = Float64Array.of(1, 2, 3)
    assert.throws(() => void (camera.at = Float64Array.of(1, 2)), wrong("a Float64Array", 3, "at"))
    assert.deepEqual(
      [...camera].map((at) => [...at]),
      [
        [2, 2, 3],
        [3, 2, 3],
      ],
    )
    same(new Camera(Float64Array.of(7, 8, 9)).at, Float64Array.of(7, 8, 9))
    assert.throws(() => new Camera(new Float64Array(4)), wrong("a Float64Array", 3, "at"))
  })
}

test("a worker copies arrays before it starts", async () => {
  for (const name of names) {
    const value = items[name][1]
    const call = native[name + "Later"]
    same(await call(value, value), [value, value])
    same(await call(value, null), [value, null])
    await assert.rejects(call(value.slice(1), null), { code: "ERR_OUT_OF_RANGE" })
    await assert.rejects(call(value, value.slice(1)), { code: "ERR_OUT_OF_RANGE" })
  }
  const numbers = Float64Array.of(1, 2)
  const texts = ["a", "b"]
  const jobs = [native.f64Later(numbers, numbers), native.textLater(texts, null)]
  numbers.fill(0)
  texts.length = 0
  same(await Promise.all(jobs), [
    [Float64Array.of(1, 2), Float64Array.of(1, 2)],
    [["a", "b"], null],
  ])
  await assert.rejects(native.f64Later(numbers, null, AbortSignal.abort()), {
    code: "ERR_BLOOD_CANCELLED",
  })
})

test("the greatest arrays fit on the stack of each thread", () => {
  writeFileSync(
    join(dir, "stack.mjs"),
    `
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { Worker, isMainThread } from "node:worker_threads"
const [binary, esm, wasm] = process.argv.slice(2)
const native = createRequire(import.meta.url)(binary)
const web = await (await import(esm)).instantiate(readFileSync(wasm))
const numbers = new Float64Array(4096).fill(1.5)
const rows = Array.from({ length: 1024 }, (_, i) => ({ name: "row " + i, id: BigInt(i) }))
const on = Array.from({ length: 32768 }, (_, i) => i % 3 === 0)
const at = new Float64Array(64).fill(2)
let tree = { at, next: [] }
// Each item and the array around it count as one level of 512.
for (let i = 1; i < 256; i++) tree = { at, next: [tree] }
function check({ sum, long, flags, deep }) {
  assert.equal(sum(numbers, numbers, numbers)[4095], 4.5)
  assert.equal(long(rows)[1023].name, "row 1023")
  assert.deepEqual(flags(on), on)
  let last = deep(tree)
  for (let i = 1; i < 256; i++) last = last.next[0]
  assert.deepEqual([last.at[63], last.next], [2, []])
}
let calls = 0
function descend() {
  try { descend() } catch {}
  if (calls < 20 && native.sum(numbers, numbers, numbers) && native.long(rows) && native.deep(tree)) calls++
}
check(native)
check(web)
if (isMainThread) {
  // Call Blood again from the end of the JavaScript stack.
  descend()
  assert.equal(calls, 20)
  const worker = new Worker(new URL(import.meta.url), { argv: process.argv.slice(2) })
  await new Promise((resolve, reject) => {
    worker.on("error", reject).on("exit", (code) => (code ? reject(new Error("exit " + code)) : resolve()))
  })
}
`,
  )
  execFileSync(
    process.execPath,
    ["stack.mjs", output.binary, pathToFileURL(wasm.esm).href, wasm.binary],
    { cwd: dir, stdio: "inherit" },
  )
})

test("a package shares a type with arrays", () => {
  const root = join(dir, "package")
  mkdirSync(join(root, "src"), { recursive: true })
  writeFileSync(join(root, "package.blood"), 'Package { name: "app", src: "src", caps: [] }\n')
  writeFileSync(
    join(root, "src/model.blood"),
    'namespace app.model\n\npub struct Cell { pub at: [u32; 2], pub names: [str; 2] = ["a", "b"] }\n',
  )
  const api = join(root, "src/api.blood")
  writeFileSync(
    api,
    "namespace app\n\npub fn swap(cells: [app.model.Cell; 2]) -> [app.model.Cell; 2] { [cells[1].clone(), cells[0].clone()] }\n",
  )
  const { swap } = require(build({ entry: api, outDir: join(root, "dist") }).binary)
  const cell = (x, names) => ({ at: Uint32Array.of(x, 0), names })
  same(swap([{ at: Uint32Array.of(1, 0) }, cell(2, ["c", "d"])]), [
    cell(2, ["c", "d"]),
    cell(1, ["a", "b"]),
  ])
  assert.throws(
    () => swap([cell(1, ["a"]), cell(2, ["c", "d"])]),
    wrong("an array", 2, "cells.0.names"),
  )
})

test("TypeScript checks the length of a short array", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  for (const line of [
    "export declare function publicKey(seed: globalThis.Uint8Array): globalThis.Uint8Array",
    "export declare function fingerprint(key: globalThis.Uint8Array): [string, string, string, string]",
    "export declare function text(items: [string, string]): [string, string]",
    "export declare function grid(items: [globalThis.Float64Array, globalThis.Float64Array]): [globalThis.Float64Array, globalThis.Float64Array]",
    "export declare function maybeRows(items: [number | null, number | null][]): [number | null, number | null][]",
    "export declare function long(items: Long[]): Long[]",
    "  members: [Counter, Counter]",
    "  names?: [string, string] | undefined",
  ])
    assert.ok(types.includes(line + "\n"), line)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import * as api from "./native/index.js"
const key: Uint8Array = api.publicKey(new Uint8Array(32))
const [first, , , last]: [string, string, string, string] = api.fingerprint(key)
const swapped: [string, string] = api.text([last, first])
api.textCall(["a", "b"], ([a, b]) => [b.trim(), a.trim()])
const at: Float64Array = new api.Camera(Float64Array.of(1, 2, 3)).at
const event: api.Event = { tag: "Moved", value: [new Uint32Array(2), "x"] }
const tree: api.Node = { at, next: [{ at, next: null }, { at, next: null }] }
const members: [api.Counter, api.Counter] = api.counters()
const rows: api.Long[] = api.long([])
// @ts-expect-error
api.text(["a"])
// @ts-expect-error
api.text(["a", "b", "c"])
// @ts-expect-error
api.textCall(["a", "b"], () => ["a"])
// @ts-expect-error
api.publicKey([1, 2])
// @ts-expect-error
api.frame({ names: ["a"] })
void [swapped, event, tree, members, rows]
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("mistakes with an array fail at their source line", () => {
  const row = "pub struct Row { pub a: str, pub b: Option<(u8, u8)> }\n"
  const counter = "pub struct C { n: u8 }\npub fn C.new() -> C { C { n: 1 } }\n"
  const limit = (size) =>
    `Use a Vec here. This array can take ${size} KB on the stack, and 32 KB is the limit.`
  const nested = (bytes) =>
    `Use a Vec for the arrays in 'T'. They can take ${bytes} bytes on the stack for every level of this type, and 512 bytes is the limit.`
  for (const [text, line, message] of [
    ["pub fn f(a: [f64; 4097]) { }", 2, limit(33)],
    ["pub fn f(a: [bool; 32769]) { }", 2, limit(33)],
    ["pub fn f(a: [[f64; 65]; 64]) { }", 2, limit(33)],
    ["pub fn f(a: [str; 3000]) { }", 2, limit(71)],
    ["pub fn f(a: [[u8; 2]; 5000]) { }", 2, limit(40)],
    ["pub fn f(a: [Option<[f64; 7]>; 600]) { }", 2, limit(38)],
    ["pub enum Side { Left, Right }\npub fn f(a: [Side; 5000]) { }", 3, limit(40)],
    [row + "pub fn f() -> [Row; 1000] { }", 3, limit(47)],
    ["pub enum E { A(u8), B(u8, u8) }\npub fn f(a: [E; 1500]) { }", 3, limit(36)],
    [
      "pub struct T {\n    pub at: [f64; 50],\n    pub to: Vec<[str; 5]>,\n    pub next: Vec<T>\n}\npub fn f(a: T) { }",
      2,
      nested(520),
    ],
    [
      "pub enum T { A([u8; 400]), B([str; 9], [str; 13]), C(Box<[T; 1]>) }\npub fn f(a: Vec<T>) { }",
      2,
      nested(536),
    ],
    [
      "pub struct T { pub next: [Box<T>; 2] }\npub fn f(a: T) { }",
      2,
      "Recursive type 'T' has no end. Put it in an Option, a collection or one of several variants.",
    ],
    ["pub fn f(a: [f64; 0]) { }", 2, "Give this array at least one item."],
    ["pub fn f() -> [(); 2] { }", 2, "Store a value in each item of this array."],
    [
      "priv const N: u64 = 2\npub fn f(a: [f64; N]) { }",
      3,
      "Write the length of this array as a number, as in `[u8; 32]`.",
    ],
    ["pub fn f(a: [f64; 2 * 2]) { }", 2, "Expected ']'. Found *."],
    ["pub fn f(a: [str]) { }", 2, /^Use a numeric element type in a slice\./],
    ["pub fn f(a: [[u8]; 2]) { }", 2, /^Use Vec<u8> for owned data\./],
    ["pub fn f(a: Option<[f64]>) { }", 2, /^Use Option<T> with a scalar.* array,/],
    ["pub fn f(a: Option<Option<[f64; 2]>>) { }", 2, /^Use Option<T> with a scalar/],
    ["pub fn f(a: Set<[u8; 2]>) { }", 2, "Use a scalar, string or fieldless enum in a set."],
    ["pub fn f(mut a: [f64; 2]) { }", 2, /^Use mut only on a class instance or a numeric slice/],
    ["pub fn f(move a: [f64; 2]) { }", 2, /^Use `move` on a numeric vector/],
    [
      "pub fn f(mut a: [f64], b: [str; 2]) { }",
      2,
      "Use only scalar and slice arguments alongside a mutable slice.",
    ],
    [counter + "pub fn f(a: [C; 2]) { }", 4, /^'C' is a class\. Pass an instance/],
    ["/// @js const\npub const A: [u8; 2] = [1, 2]", 3, /^Use a scalar, string or fieldless enum/],
  ])
    assert.throws(
      () => parseModule("namespace arrays\n" + text, "arrays.blood"),
      (error) => {
        const [, at, rest] = /^arrays\.blood:(\d+):\d+: (.*)$/s.exec(error.message)
        assert.equal(Number(at), line, error.message)
        if (typeof message === "string") assert.equal(rest, message)
        else assert.match(rest, message)
        return true
      },
      text,
    )
  for (const text of [
    "pub fn f(a: [f64; 4096], b: [u8; 32768], c: [bool; 32768], d: [[u8; 8]; 4096]) { }",
    row + "pub fn f(a: [Row; 682]) { }",
    "pub struct T { pub at: [f64; 64], pub next: Vec<T> }\npub fn f(a: [T; 2]) { }",
    "pub enum T { A([f64; 64]), B([str; 21]), C(Vec<T>) }\npub fn f(a: T) { }",
    // Blood refuses this one, because its size has no end.
    "pub enum T { A(u8), B([T; 2]) }\npub fn f(a: T) { }",
    "pub fn f(a: [f64; 0x1_0u64], b: [u8; 0b11], c: [u8; 0o17]) { }",
  ])
    parseModule("namespace arrays\n" + text, "arrays.blood")
})
