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

const dir = mkdtempSync(join(tmpdir(), "blood-js-chaining-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const source =
  readFileSync(new URL("../examples/table.blood", import.meta.url), "utf8") +
  `
@derive(Show)
pub enum Fault { Negative }

/// @js portable
pub struct Sum { priv total: i64 }
pub fn Sum.new() -> Sum { Sum { total: 0 } }
/// @js get
pub fn Sum.total(sum: Sum) -> i64 { sum.total }
/// Add a number.
/// @js this
pub fn Sum.add(mut sum: Sum, n: i64 = 1) { sum.total += n }
/// @js this name=addAll
pub fn Sum.add_all(mut sum: Sum, other: Sum) { sum.total += other.total }
/// @js this
pub fn Sum.check(sum: Sum) fails { Fault } { if sum.total < 0 { fail .Negative } }
/// @js this
pub fn Sum.visit(sum: Sum, each: i64 -> ()) { each(sum.total) }
/// @js this
pub fn Sum.crash(mut sum: Sum) { assert sum.total == 1 }
/// @js async this
pub fn Sum.later(mut sum: Sum, n: i64) -> Result<(), str> {
    if n < 0 { return .Err("Pass a positive number.") }
    sum.total += n
    .Ok(())
}
/// @js this await
pub fn Sum.ask(mut sum: Sum, read: () -> i64) { sum.total += read() }
`
const entry = join(dir, "chaining.blood")
writeFileSync(entry, source)
let native, web, output
before(async () => {
  output = build({ entry, outDir: join(dir, "native"), release: true })
  native = require(output.binary)
  const webEntry = join(dir, "web.blood")
  writeFileSync(
    webEntry,
    source.replace("@js async this", "@js this").replace("this await", "this"),
  )
  const wasm = buildWasm({ entry: webEntry, outDir: join(dir, "web"), release: true })
  const lib = await import(pathToFileURL(wasm.esm))
  web = () => lib.instantiate(readFileSync(wasm.binary))
})

for (const runtime of ["native", "web"]) {
  const api = async () => (runtime === "native" ? native : web())

  test(runtime + " methods return the instance that JavaScript called", async () => {
    const { Sum, Table } = await api()
    const table = new Table(["Name", "Stars"])
    assert.equal(table.row(["a", "1"]), table)
    assert.equal(
      `${table.row(["ሰላም", "2"]).row(["", "3"])}`,
      "| Name | Stars |\n| --- | --- |\n| a | 1 |\n| ሰላም | 2 |\n|  | 3 |",
    )
    const sum = new Sum()
    const seen = []
    assert.equal(
      sum
        .add(40n)
        .add()
        .visit((n) => seen.push(n))
        .addAll(new Sum().add())
        .check(),
      sum,
    )
    assert.deepEqual([sum.total, seen], [42n, [41n]])
    // A subclass keeps its own methods between the calls.
    class Twice extends Sum {
      double() {
        return this.add(this.total)
      }
    }
    const twice = new Twice().add(3n).double().add(1n).double()
    assert.ok(twice instanceof Twice)
    assert.equal(twice.total, 14n)
    assert.equal(Sum.prototype.add.call(twice, 1n), twice)
  })

  test(runtime + " a failed call throws instead", async () => {
    const { Sum, Table } = await api()
    const table = new Table(["a"])
    assert.throws(() => table.row([]), { code: "ERR_BLOOD_RESULT", message: /one cell/ })
    assert.equal(table.row(["b"]), table)
    const sum = new Sum()
    assert.throws(() => sum.add(-1n).check(), { code: "ERR_BLOOD_RESULT", message: /Negative/ })
    assert.throws(() => sum.add(1), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => sum.addAll(sum), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => Sum.prototype.add.call({}, 1n), TypeError)
    assert.equal(sum.add(2n).total, 1n)
    sum.dispose()
    assert.throws(() => sum.add(), { code: "ERR_BLOOD_DISPOSED" })
    const cause = new Error("stop")
    const visit = () => {
      throw cause
    }
    assert.throws(
      () => new Sum().visit(visit),
      (error) => error === cause,
    )
    const fresh = await api()
    assert.throws(() => new fresh.Sum().crash(), { code: "ERR_BLOOD_TRAP" })
  })
}

test("a worker resolves with the instance", async () => {
  const sum = new native.Sum()
  const pending = sum.later(40n)
  assert.throws(() => sum.add(), { code: "ERR_BLOOD_BUSY" })
  assert.equal(await pending, sum)
  assert.equal(await sum.ask(async () => 1n), sum)
  assert.equal((await sum.later(1n)).total, 42n)
  await assert.rejects(sum.later(-1n), { code: "ERR_BLOOD_RESULT", message: /positive/ })
  const cause = new Error("no number")
  await assert.rejects(
    sum.ask(() => Promise.reject(cause)),
    (error) => error === cause,
  )
  const controller = new AbortController()
  const aborted = new native.Sum().later(1n, controller.signal)
  controller.abort()
  await assert.rejects(aborted, { code: "ERR_BLOOD_CANCELLED" })
  // The caller can also select a method at build time.
  const { binary } = build({ entry, outDir: join(dir, "selected"), async: ["Sum.add"] })
  const { Sum } = require(binary)
  const chosen = new Sum()
  assert.equal(await chosen.add(2n), chosen)
  assert.equal(chosen.total, 2n)
})

test("the instance survives garbage collection during a worker call", () => {
  const code = `
    import assert from "node:assert/strict"
    import { Sum } from ${JSON.stringify(pathToFileURL(entry).href)}
    for (let round = 0; round < 10; round++) {
      const calls = Array.from({ length: 50 }, (_, i) => new Sum().later(BigInt(i)))
      gc()
      const sums = await Promise.all(calls)
      gc()
      assert.deepEqual(sums.map((sum) => sum.add().total), sums.map((_, i) => BigInt(i) + 1n))
    }
  `
  const register = ["--expose-gc", "--import", "@farming-labs/blood-js/register"]
  execFileSync(process.execPath, [...register, "--input-type=module", "-e", code])
})

test("declarations return the type of the instance", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  assert.match(types, /\/\*\*\n   \* Add a number\.\n   \*\/\n  add\(n\?: bigint\): this\n/)
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import { Sum, Table } from "./native/index.js"
import { instantiate } from "./web/index.js"
const text: string = new Table(["a"]).row(["b"]).row(["c"]).toString()
class Twice extends Sum {
  double() { return this.add(this.total) }
}
const twice: Twice = new Twice().add(1n).double().check()
const later: Promise<Twice> = twice.later(1n, new AbortController().signal)
const total: bigint = (await (await later).ask(async () => 1n)).double().total
const web = await instantiate(new Uint8Array())
const sum = new web.Sum()
const same: typeof sum = sum.add(1n).visit(() => {})
// @ts-expect-error The method returns an instance.
const wrong: void extends ReturnType<Sum["add"]> ? true : never = true
// @ts-expect-error Each call still checks its arguments.
twice.add(1)
`,
  )
  const options = "--strict --noEmit --module nodenext --target esnext --lib esnext,dom"
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), ...options.split(" "), "consumer.mts"],
    { cwd: dir, stdio: "inherit" },
  )
})

test("unsupported uses fail at the source line", () => {
  const classes = `namespace bad
pub struct Sum { priv n: i32 }
pub fn Sum.new() -> Sum { Sum { n: 1 } }
/// @js external
pub struct Pool { priv n: i32 }
pub fn Pool.new() -> Pool { Pool { n: 1 } }
`
  const parse = (declaration) => parseModule(classes + declaration, "bad.blood")
  const message =
    "Use `@js this` on a class method that returns nothing. JavaScript gets its instance."
  for (const declaration of [
    "/// @js this\npub fn run() { }",
    "/// @js this\npub fn Sum.make() { }",
    "/// @js this\npub fn Sum.value(sum: Sum) -> i32 { 1 }",
    "/// @js this\npub fn Sum.value(sum: Sum) -> Result<i32, str> { .Ok(1) }",
    "/// @js this\npub fn Sum.copy(sum: Sum) -> Sum { Sum { n: sum.n } }",
    "/// @js this\npub fn Pool.grow(mut pool: Pool) { }",
    "/// @js this iterator\npub fn Sum.next(mut sum: Sum) -> Option<i32> { .None }",
    "/// @js this set\npub fn Sum.value(mut sum: Sum, n: i32) { sum.n = n }",
  ])
    assert.throws(
      () => parse(declaration),
      (error) => {
        assert.match(error.message, /^bad\.blood:8:\d+: /, declaration)
        assert.equal(error.message.replace(/^bad\.blood:\d+:\d+: /, ""), message, declaration)
        return true
      },
    )
  assert.throws(
    () => parse("/// @js this this\npub fn Sum.run(sum: Sum) { }"),
    /bad\.blood:7:1: .*Specify each setting once/,
  )
  const [, , method] = parse("/// @js this\npub fn Sum.run(sum: Sum) { }").functions
  assert.equal(method.member.chain, true)
})
