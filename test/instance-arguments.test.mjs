import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-instance-arguments-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/instances.blood", import.meta.url), "utf8") +
  `
pub struct Key { priv code: str, priv uses: u32 }
pub fn Key.new(code: str) -> Key { Key { code: code.clone(), uses: 0 } }
/// @js get
pub fn Key.code(key: Key) -> str { key.code.clone() }
/// @js get
pub fn Key.uses(key: Key) -> u32 { key.uses }
pub fn Key.matches(key: Key, other: Key) -> bool { key.code == other.code }
pub fn Key.absorb(mut key: Key, other: Key) -> str {
    key.code = "\${key.code}\${other.code}"
    key.code.clone()
}
pub fn Key.swap(mut key: Key, mut other: Key) {
    let code = key.code.clone()
    key.code = other.code.clone()
    other.code = code
}
pub fn join(a: Key, b: Key, c: Key) -> str { "\${a.code}\${b.code}\${c.code}" }

pub struct Lock { priv code: str, priv opened: u32 }
pub fn Lock.new(key: Key) -> Result<Lock, str> {
    if key.code == "" { .Err("Use a key with a code.") } else { .Ok(Lock { code: key.code.clone(), opened: 0 }) }
}
/// Open the lock and count the use on both sides.
pub fn Lock.open(mut lock: Lock, mut key: Key) -> Result<u32, str> {
    if lock.code != key.code { return .Err("Wrong key.") }
    lock.opened += 1u32
    key.uses += 1u32
    .Ok(lock.opened)
}
pub fn describe(key: Option<Key>, other: Option<Key>, lock: Option<Lock>) -> str {
    let a = if key is .Some(k) { k.code.clone() } else { "-" }
    let b = if other is .Some(k) { k.code.clone() } else { "-" }
    let c = if lock is .Some(l) { l.code.clone() } else { "-" }
    "\${a}\${b}\${c}"
}
pub fn visit(key: Key, lock: Lock, run: str -> i32) -> i32 { run("\${key.code}\${lock.code}") }
pub struct Row { pub amount: i32 }
pub fn spend(mut key: Key, row: Row) -> i32 { key.uses += 1u32; row.amount }
pub fn crash(key: Key, mut lock: Lock, spare: Key) -> i32 { assert lock.code != key.code; 1 }

/// @js external
pub struct Token { priv code: str }
pub fn Token.new(key: Key) -> Token { Token { code: key.code.clone() } }
pub fn Token.open(token: Token, mut lock: Lock, other: Token) -> bool {
    lock.opened += 1u32
    lock.code == token.code && token.code == other.code
}
pub fn inspect(token: Token, key: Option<Token>) -> str {
    if key is .Some(other) { "\${token.code}\${other.code}" } else { token.code.clone() }
}

/// @js portable
pub struct Data { priv items: Vec<u32> }
pub fn Data.new(items: Vec<u32>) -> Data { Data { items: items.clone() } }
/// @js async
pub fn Data.append(mut data: Data, other: Data) -> Data {
    for item in other.items { data.items.push(item) }
    Data { items: data.items.clone() }
}
/// @js async
pub fn total(data: Data, other: Option<Data>) -> u32 {
    let sum = 0u32
    for item in data.items { sum += item }
    if other is .Some(more) { for item in more.items { sum += item } }
    sum
}
/// @js await
pub fn ask(mut data: Data, other: Data, next: u32 -> u32) -> u32 {
    let item = next(other.items[0])
    data.items.push(item)
    item
}
/// @js async
pub fn burst(mut data: Data, other: Data) { assert data.items.len() == other.items.len() }
`
const entry = join(dir, "vault.blood")
const syncEntry = join(dir, "sync.blood")
writeFileSync(entry, source)
writeFileSync(syncEntry, source.replace(/^\/\/\/ @js (async|await)\n/gm, ""))

let native, web, output, instantiate
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const wasm = buildWasm({ entry: syncEntry, outDir: join(dir, "web"), release: true })
  const lib = await import(pathToFileURL(wasm.esm))
  instantiate = () => lib.instantiate(readFileSync(wasm.binary))
  web = await instantiate()
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " functions and methods read instances of any class", () => {
    const { Key, Lock, Range, Version, describe, join, newest, parseVersion } = api()
    const range = new Range("1.4.2")
    assert.equal(range.includes(new Version(1, 9, 0)), true)
    assert.equal(range.includes(new Version(2, 0, 0)), false)
    const first = new Version(1, 2, 3)
    assert.equal(newest(first, parseVersion("1.10.0")).text, "1.10.0")
    assert.equal(newest(first, parseVersion("x")).text, "1.2.3")
    const a = new Key("a")
    const b = new Key("ሰላም\0")
    assert.equal(a.matches(new Key("a")), true)
    assert.equal(a.matches(b), false)
    assert.equal(join(a, b, new Key("c")), "aሰላም\0c")
    const lock = new Lock(a)
    assert.equal(lock.open(a), 1)
    assert.equal(describe(a, null, lock), "a-a")
    assert.equal(describe(null, null, null), "---")
    for (const item of [a, b, lock]) item.dispose()
  })

  test(runtime + " one instance can fill several parameters that only read it", () => {
    const { Key, describe, join } = api()
    const [a, b, c] = ["a", "b", "c"].map((code) => new Key(code))
    assert.equal(a.matches(a), true)
    for (const keys of [
      [a, a, a],
      [a, a, b],
      [a, b, a],
      [b, a, a],
      [c, b, a],
    ])
      assert.equal(join(...keys), keys.map((key) => key.code).join(""))
    assert.equal(describe(a, a, null), "aa-")
    assert.deepEqual([a.code, b.code, c.code], ["a", "b", "c"])
  })

  test(runtime + " a changed instance keeps its new state and must be separate", () => {
    const { Key, Lock } = api()
    const [a, b] = [new Key("a"), new Key("b")]
    const lock = new Lock(a)
    assert.equal(lock.open(a), 1)
    assert.equal(lock.open(a), 2)
    assert.deepEqual([a.uses, b.uses], [2, 0])
    assert.throws(() => lock.open(b), { code: "ERR_BLOOD_RESULT", message: "Wrong key." })
    a.swap(b)
    assert.deepEqual([a.code, b.code], ["b", "a"])
    assert.equal(a.absorb(b), "ba")
    for (const call of [() => a.swap(a), () => a.absorb(a)])
      assert.throws(call, {
        name: "TypeError",
        code: "ERR_INVALID_ARG_TYPE",
        message: "Pass a separate instance for argument `other`.",
      })
    assert.deepEqual([a.code, a.absorb(b)], ["ba", "baa"])
  })

  test(runtime + " rejects other values and disposed instances without losing state", () => {
    const { Key, Lock, Range, Token, Version, describe, join } = api()
    const key = new Key("a")
    const range = new Range("1.0.0")
    const message = "Pass an instance of Version for argument `version`."
    for (const value of [
      undefined,
      null,
      1,
      "1.0.0",
      {},
      [],
      () => {},
      key,
      range,
      Version,
      Version.prototype,
      Object.create(Version.prototype),
      Object.create(new Version(1, 0, 0)),
      new Proxy(new Version(1, 0, 0), {}),
      Token(key),
    ])
      assert.throws(() => range.includes(value), { code: "ERR_INVALID_ARG_TYPE", message })
    assert.throws(() => range.includes(), { code: "ERR_INVALID_ARG_COUNT" })
    assert.throws(() => describe(undefined, null, null), { code: "ERR_INVALID_ARG_TYPE" })
    const gone = new Key("b")
    gone.dispose()
    assert.throws(() => join(key, gone, key), { code: "ERR_BLOOD_DISPOSED" })
    assert.throws(() => new Lock(gone), { code: "ERR_BLOOD_DISPOSED" })
    // Each failed call releases the instances that it already held.
    assert.throws(() => join(key, key, {}), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(join(key, key, key), "aaa")
    assert.throws(() => new Lock(new Key("")), { code: "ERR_BLOOD_RESULT" })
    class Master extends Key {}
    assert.equal(key.matches(new Master("a")), true)
  })

  test(runtime + " keeps every instance of a call exclusive while JavaScript runs", () => {
    const { Key, Lock, spend, visit } = api()
    const key = new Key("a")
    const lock = new Lock(key)
    const codes = []
    const attempt = (call) => {
      try {
        call()
      } catch (error) {
        codes.push(error.code)
      }
    }
    // An accessor of a later argument runs after the call has taken the key.
    const row = {
      get amount() {
        attempt(() => key.dispose())
        attempt(() => key.code)
        attempt(() => key.matches(key))
        return 7
      },
    }
    assert.equal(spend(key, row), 7)
    assert.deepEqual(codes.splice(0), Array(3).fill("ERR_BLOOD_BUSY"))
    assert.deepEqual([key.uses, key.code], [1, "a"])
    assert.throws(
      () =>
        spend(key, {
          get amount() {
            throw new RangeError("stop")
          },
        }),
      RangeError,
    )
    assert.equal(key.uses, 1)
    if (runtime === "native") {
      const run = (text) => {
        attempt(() => key.dispose())
        attempt(() => lock.open(key))
        attempt(() => new Key("b").matches(key))
        return text.length
      }
      assert.equal(visit(key, lock, run), 2)
      assert.deepEqual(codes.splice(0), Array(3).fill("ERR_BLOOD_BUSY"))
    }
    assert.equal(lock.open(key), 1)
  })

  test(runtime + " external values go into other functions and classes", () => {
    const { Key, Lock, Token, inspect } = api()
    const key = new Key("a")
    const token = Token(key)
    const other = Token(new Key("b"))
    const lock = new Lock(key)
    assert.equal(Token.open(token, lock, token), true)
    assert.equal(Token.open(token, lock, other), false)
    assert.equal(inspect(token, other), "ab")
    assert.equal(inspect(token, token), "aa")
    assert.equal(inspect(token, null), "a")
    for (const value of [key, {}, 1, undefined])
      assert.throws(() => inspect(value, null), {
        code: "ERR_INVALID_ARG_TYPE",
        message: "Pass a handle from Token for argument `token`.",
      })
    Token.dispose(other)
    assert.throws(() => inspect(token, other), { code: "ERR_BLOOD_DISPOSED" })
    assert.equal(inspect(token, null), "a")
  })
}

test("a trap or an escaped exception closes every instance of the call", async () => {
  const { Key, Lock, crash, visit } = native
  const make = () => {
    const key = new Key("a")
    return [key, new Lock(key), new Key("spare"), new Key("bystander")]
  }
  const [key, lock, spare, bystander] = make()
  assert.throws(() => crash(key, lock, spare), { code: "ERR_BLOOD_TRAP" })
  assert.throws(() => key.code, { code: "ERR_BLOOD_DISPOSED" })
  assert.throws(() => lock.open(bystander), { code: "ERR_BLOOD_DISPOSED" })
  assert.throws(() => spare.code, { code: "ERR_BLOOD_DISPOSED" })
  assert.equal(bystander.code, "bystander")
  key.dispose()
  const cause = new Error("stop")
  const stop = () => {
    throw cause
  }
  const [second, door] = make()
  assert.throws(
    () => visit(second, door, stop),
    (error) => error === cause,
  )
  assert.throws(() => second.code, { code: "ERR_BLOOD_DISPOSED" })

  const closed = await instantiate()
  const item = new closed.Key("a")
  assert.throws(() => closed.crash(item, new closed.Lock(item), item), { code: "ERR_BLOOD_TRAP" })
  assert.throws(() => item.code, { code: "ERR_BLOOD_CLOSED" })
  // An instance belongs to the module that created it.
  assert.throws(() => new web.Key("a").matches(item), { code: "ERR_INVALID_ARG_TYPE" })
})

test("a worker holds the instances that it uses", async () => {
  const { Data, ask, burst, total } = native
  const data = new Data(Uint32Array.of(1, 2))
  const other = new Data(Uint32Array.of(3))
  const pending = data.append(other)
  await assert.rejects(total(other, null), { code: "ERR_BLOOD_BUSY" })
  assert.throws(() => data.dispose(), { code: "ERR_BLOOD_BUSY" })
  assert.throws(() => other.dispose(), { code: "ERR_BLOOD_BUSY" })
  const joined = await pending
  assert.ok(joined instanceof Data)
  assert.equal(await total(data, other), 9)
  assert.equal(await total(data, data), 12)
  await assert.rejects(data.append(data), { code: "ERR_INVALID_ARG_TYPE" })
  await assert.rejects(total(data, other, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
  await assert.rejects(total(data, {}), { code: "ERR_INVALID_ARG_TYPE" })
  assert.equal(await ask(data, other, async (n) => n * 2), 6)
  assert.equal(await total(data, null), 12)

  // The native job can outlive an aborted promise, so its instances stay out of the next calls.
  const controller = new AbortController()
  const [late, later] = [new Data(new Uint32Array(1)), new Data(new Uint32Array(1))]
  const aborted = total(late, later, controller.signal)
  controller.abort()
  await assert.rejects(aborted, { code: "ERR_BLOOD_CANCELLED" })
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const held = ask(data, other, (n) => {
    entered.resolve(n)
    return gate.promise
  })
  assert.equal(await entered.promise, 3)
  await assert.rejects(total(joined, other), { code: "ERR_BLOOD_BUSY" })
  assert.equal(await total(joined, null), 6)
  gate.resolve(5)
  assert.equal(await held, 5)

  await assert.rejects(burst(data, other), { code: "ERR_BLOOD_TRAP" })
  await assert.rejects(total(data, null), { code: "ERR_BLOOD_DISPOSED" })
  await assert.rejects(total(other, null), { code: "ERR_BLOOD_DISPOSED" })
  const cause = new Error("stop")
  const last = new Data(Uint32Array.of(1))
  await assert.rejects(
    ask(joined, last, () => Promise.reject(cause)),
    (error) => error === cause,
  )
  for (const item of [joined, last])
    await assert.rejects(total(item, null), { code: "ERR_BLOOD_DISPOSED" })
})

test("instances stay alive during a worker call and threads can close around them", async () => {
  execFileSync(process.execPath, [
    "--expose-gc",
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
import assert from "node:assert/strict"
import { Data, Key, Lock, ask } from ${JSON.stringify(pathToFileURL(entry).href)}
const gate = Promise.withResolvers()
const entered = Promise.withResolvers()
const work = ask(new Data(Uint32Array.of(1)), new Data(Uint32Array.of(41)), (n) => {
  entered.resolve()
  return gate.promise.then(() => n + 1)
})
await entered.promise
for (let i = 0; i < 4; i++) { gc(); await new Promise(setImmediate) }
gate.resolve()
assert.equal(await work, 42)
const key = new Key("a")
assert.equal(new Lock(key).open(key), 1)
`,
  ])
  const worker = new Worker(
    `
const { parentPort, workerData } = require("node:worker_threads")
const { Data, ask } = require(workerData)
ask(new Data(Uint32Array.of(1)), new Data(Uint32Array.of(2)), () => {
  parentPort.postMessage("waiting")
  return new Promise(() => {})
})
`,
    { eval: true, workerData: output.binary },
  )
  assert.deepEqual(await once(worker, "message"), ["waiting"])
  assert.equal(await worker.terminate(), 1)
  assert.equal(await native.total(new native.Data(Uint32Array.of(42)), null), 42)
})

test("declarations name the class of each instance argument", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  assert.match(
    types,
    /Open the lock and count the use on both sides\.\n\s+\* Mutates key in place\./,
  )
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Data, Key, Lock, Range, Token, Version, describe, inspect, newest, parseVersion, total } from "./native/index.js"
import { instantiate } from "./web/index.js"
const included: boolean = new Range("1.0.0").includes(new Version(1, 2, 3))
const best: Version = newest(new Version(1, 0, 0), parseVersion("2.0.0"))
const key = new Key("a")
const lock = new Lock(key)
const opened: number = lock.open(key)
const text: string = describe(key, null, lock) + inspect(Token(key), null)
const sum: Promise<number> = total(new Data(Uint32Array.of(1)), null, new AbortController().signal)
const web = await instantiate(new Uint8Array())
web.describe(new web.Key("a"), null, null)
// @ts-expect-error A lock is not a key.
lock.open(lock)
// @ts-expect-error Only the second version can be missing.
newest(parseVersion("1.0.0"), null)
// @ts-expect-error A plain object holds no Blood state.
new Range("1.0.0").includes({ text: "1.0.0" })
// @ts-expect-error A handle is not an instance of a class.
lock.open(Token(key))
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
    { cwd: dir, stdio: "inherit" },
  )
})

test("unsupported instance parameters fail at the source line", () => {
  const classes = `namespace bad
pub struct Plain { priv n: i32 }
pub fn Plain.new() -> Plain { Plain { n: 1 } }
/// @js portable
pub struct Moved { priv n: i32 }
pub fn Moved.new() -> Moved { Moved { n: 1 } }
`
  const parse = (declaration) => parseModule(classes + declaration, "bad.blood")
  for (const type of ["Vec<Plain>", "(Plain, i32)", "Map<str, Plain>", "Option<Vec<Plain>>"])
    assert.throws(
      () => parse(`pub fn read(value: ${type}) { }`),
      /bad\.blood:7:\d+: 'Plain' is a class\./,
      type,
    )
  assert.throws(() => parse("pub struct Row { pub plain: Plain }\npub fn read(row: Row) { }"), {
    message: /'Plain' is a class\./,
  })
  assert.throws(
    () => parse("pub fn read(run: Plain -> i32) { }"),
    /Use a record instead of 'Plain' in this callback\./,
  )
  assert.throws(() => parse("pub fn read(run: i32 -> Plain) { }"), /'Plain' is a class\./)
  assert.throws(() => parse("pub fn read(mut plain: Option<Plain>) { }"), /Use mut only on/)
  assert.throws(
    () => parse("pub fn read(move plain: Plain) { }"),
    /Remove `move`\. JavaScript can still use this Plain/,
  )
  assert.throws(
    () => parse("pub fn fill(mut out: [u8], plain: Plain) { }"),
    /Use only scalar and slice arguments/,
  )
  for (const declaration of [
    "pub fn read(plain: Plain) { }",
    "pub fn read(plain: Option<Plain>) { }",
    "pub fn Moved.read(moved: Moved, mut plain: Plain) { }",
    "pub fn Moved.read(n: i32, plain: Plain) { }",
  ]) {
    assert.throws(() => parse("/// @js async\n" + declaration), /@js portable/, declaration)
    const file = join(dir, "pinned.blood")
    writeFileSync(file, classes + declaration)
    const name = /fn ([\w.]+)/.exec(declaration)[1]
    assert.throws(() => generateTypes({ entry: file, async: [name] }), { code: "ERR_BLOOD_ASYNC" })
    assert.match(generateTypes({ entry: file }), /plain: Plain/)
  }
  parse("/// @js async\npub fn read(mut moved: Moved, other: Option<Moved>) { }")
})
