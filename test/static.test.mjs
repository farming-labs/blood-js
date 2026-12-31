import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { getEventListeners } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-static-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const example = fileURLToPath(new URL("../examples/static.blood", import.meta.url))
const source = readFileSync(example, "utf8")
const entry = join(dir, "static.blood")
writeFileSync(
  entry,
  source +
    `
/// @js name=checkValue
pub fn Total.checked(value:i32) -> Result<i32,str> {
  if value < 0 { return .Err("Negative value.") }
  .Ok(value)
}
/// @js async tasks
pub fn Total.increment(xs: [i32]) -> Vec<i32> needs { std.tasks.Tasks } {
    std.tasks.par_map(xs) { n => n+1 }
}
/// @js external
pub struct Offset { priv amount: i32 }
pub fn Offset.new(n:i32)->Offset { Offset { amount: n } }
pub fn Offset.read(value:Offset)->i32 { value.amount }
/// @js async
pub fn Offset.add(a:i32,b:i32)->i32 { a+b }
`,
)

test("static workers copy input, await JS and keep external and class state local", async () => {
  const options = { entry, async: ["Total.checkValue"] }
  const out = build({ ...options, outDir: join(dir, "native"), release: true })
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict"
    import { createRequire } from "node:module"
    const { Total } = createRequire(import.meta.url)(process.argv[1])
    const result = Total.increment(Int32Array.of(19, 21))
    assert.ok(result instanceof Promise)
    assert.deepEqual(await result, Int32Array.of(20, 22))
  `,
      out.binary,
    ],
    { env: { ...process.env, BLOOD_THREADS: "2" } },
  )
  const { Total, Offset } = require(out.binary)
  assert.equal((await import(pathToFileURL(out.esm))).Total, Total)
  assert.equal(require(out.cjs).Offset, Offset)
  const total = new Total(10)
  const offset = Offset(30)
  try {
    const input = Int32Array.of(20, 22)
    const pending = Total.sumValues(input)
    input.fill(0)
    assert.ok(pending instanceof Promise)
    assert.equal(await pending, 42)
    assert.equal(await Total.transform(40, async (n) => n + 2), 42)
    const error = new Error("callback failed")
    await assert.rejects(
      Total.transform(8, async () => {
        throw error
      }),
      (e) => e === error,
    )
    const signal = new AbortController().signal
    await assert.rejects(Total.checkValue(-1, signal), { code: "ERR_BLOOD_RESULT" })
    assert.equal(getEventListeners(signal, "abort").length, 0)
    await assert.rejects(Total.checkValue(3, AbortSignal.abort()), { code: "ERR_BLOOD_CANCELLED" })
    assert.equal(await Total.checkValue(42), 42)
    const sum = Offset.add(20, 22)
    assert.ok(sum instanceof Promise)
    assert.equal(await sum, 42)
    assert.equal(Offset.read(offset), 30)
    assert.equal(total.value(), 10)
  } finally {
    total.dispose()
    Offset.dispose(offset)
  }
  assert.equal(readFileSync(out.types, "utf8"), generateTypes(options))
  writeFileSync(
    join(dir, "consumer.mts"),
    `
    import {Total,Offset} from "./native/index.js"
    const a: Promise<number> =Total.sumValues(new Int32Array())
    const b: Promise<number> =Total.checkValue(1, new AbortController().signal)
    const c: Promise<number> =Total.transform(1, async n=>n+1)
    const d: Promise<number> =Offset.add(20,22)
    const e: number =new Total(0).value()
    // @ts-expect-error Only the public name is exported.
    Total.checked(1)
    // @ts-expect-error The optional final argument is a signal.
    Total.sumValues(new Int32Array(),false)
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
      "consumer.mts",
    ],
    { cwd: dir },
  )
})

test("qualified CLI names, async annotations, and synchronous defaults agree", async () => {
  const standalone = join(dir, "plain.blood")
  writeFileSync(standalone, source.replace("@js async", "@js").replace("/// @js await", ""))
  const outDir = join(dir, "cli")
  execFileSync(process.execPath, [
    "dist/cli.js",
    "build",
    standalone,
    "--async",
    "Total.sumValues",
    "-o",
    outDir,
  ])
  const { Total } = require(outDir)
  const result = Total.sumValues(Int32Array.of(42))
  assert.ok(result instanceof Promise)
  assert.equal(await result, 42)
  assert.equal(
    Total.transform(10, (n) => n + 1),
    11,
  )
  const w = buildWasm({ entry: standalone, outDir: join(dir, "web") })
  const api = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
  assert.equal(api.Total.sumValues(Int32Array.of(42)), 42)
  execFileSync(process.execPath, [
    "--import",
    "@farming-labs/blood-js/register",
    "--input-type=module",
    "-e",
    `
    import assert from "node:assert/strict"
    import { Total } from ${JSON.stringify(pathToFileURL(example).href)}
    const result=Total.sumValues(Int32Array.of(40,2))
    assert.ok(result instanceof Promise)
    assert.equal(await result,42)
  `,
  ])
})

test("worker selections reject handles, constructor results, private names and WebAssembly", () => {
  const factory = join(dir, "factory.blood")
  writeFileSync(factory, source + "\npub fn Total.zero()->Total { Total.new(0) }")
  for (const name of [
    "Total",
    "Total.new",
    "Total.value",
    "Total.zero",
    "Total.sum_values",
    "sumValues",
  ]) {
    assert.throws(() => generateTypes({ entry: factory, async: [name] }), {
      code: "ERR_BLOOD_ASYNC",
    })
  }
  for (const name of ["new", "value", "zero"]) {
    assert.throws(
      () =>
        parseModule(
          readFileSync(factory, "utf8").replace(
            "pub fn Total." + name,
            "/// @js async\npub fn Total." + name,
          ),
        ),
      /synchronous/,
    )
  }
  assert.throws(() => generateTypes({ entry, async: ["Offset.read"] }), { code: "ERR_BLOOD_ASYNC" })
  assert.throws(() => buildWasm({ entry, outDir: join(dir, "reject") }), {
    code: "ERR_BLOOD_ASYNC",
  })
})
