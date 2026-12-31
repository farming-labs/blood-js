import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, after, before } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-callback-"))
const entry = fileURLToPath(new URL("../examples/callbacks.blood", import.meta.url))
let native, instantiate
before(async () => {
  native = createRequire(import.meta.url)(
    build({ entry, outDir: join(dir, "native"), release: true }).binary,
  )
  const w = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  const m = await import(pathToFileURL(w.esm))
  instantiate = () => m.instantiate(readFileSync(w.binary))
})
after(() => rmSync(dir, { recursive: true, force: true }))
for (const target of ["native", "web"]) {
  test(target + " invokes JS callbacks with typed arguments and strict results", async () => {
    const mod = target === "native" ? native : await instantiate()
    assert.equal(
      mod.twice(10, (n) => n * 2 + 1),
      43,
    )
    assert.equal(
      mod.combine(2n ** 64n - 1n, 2n, (a, b) => a - b),
      2n ** 64n - 3n,
    )
    assert.equal(
      mod.ready(() => true),
      true,
    )
    const items = []
    mod.visit(Int16Array.of(-32768, -1, 0, 32767), (x) => {
      items.push(x)
    })
    assert.deepEqual(items, [-32768, -1, 0, 32767])
    assert.throws(() => mod.ready(false), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => mod.twice(1, () => 1.5), { code: "ERR_OUT_OF_RANGE" })
  })
  test(target + " copies text and bytes in both callback directions", async () => {
    const mod = target === "native" ? native : await instantiate()
    for (const text of ["", "ሰላም\0世界", "海".repeat(65536)]) {
      assert.equal(
        mod.decorate(text, (s, n) => s + n),
        text + "12",
      )
    }
    assert.equal(
      mod.decorate("source", () => ""),
      "",
    )
    const input = Uint8Array.of(0, 1, 255, 2, 0)
    const expected = [1, 255, 2]
    let held
    const result = mod.transform_bytes(input.subarray(1, 4), (data) => {
      held = data
      assert.deepEqual([...data], expected)
      data[1] = 42
      return data.subarray(1, 3)
    })
    held.fill(9)
    assert.deepEqual([...result], [42, 2])
    assert.deepEqual([...input], [0, 1, 255, 2, 0])
    assert.deepEqual([...mod.transform_bytes(new Uint8Array(), (x) => x)], [])
    assert.throws(() => mod.decorate("", () => 1), { code: "ERR_INVALID_ARG_TYPE" })
    for (const value of [
      new Uint8Array(new SharedArrayBuffer(1)),
      Int8Array.of(1),
      new Uint8Array(1),
    ]) {
      if (value.buffer instanceof ArrayBuffer && value instanceof Uint8Array)
        structuredClone(value, { transfer: [value.buffer] })
      const fresh = target === "native" ? mod : await instantiate()
      assert.throws(() => fresh.transform_bytes(input, () => value), {
        code: "ERR_INVALID_ARG_TYPE",
      })
    }
  })
  test(target + " rethrows the original exception and stops further callbacks", async () => {
    const mod = target === "native" ? native : await instantiate()
    let calls = 0
    const error = new Error("stop")
    assert.throws(
      () =>
        mod.twice(1, () => {
          calls++
          throw error
        }),
      (e) => e === error,
    )
    assert.equal(calls, 1)
    if (target === "native")
      assert.equal(
        mod.twice(40, (n) => n + 1),
        42,
      )
    else assert.throws(() => mod.ready(() => true), { code: "ERR_BLOOD_CLOSED" })
  })
}

test("callback types describe the JS domain and synchronous replies in both execution modes", () => {
  assert.match(generateTypes({ entry }), /transform: \(arg0: number\) => number/)
  assert.match(
    generateTypes({ entry, async: ["twice"] }),
    /twice\(x: number, transform: \(arg0: number\) => number, \$signal\?: globalThis.AbortSignal\): Promise<number>/,
  )
})

test("TypeScript preserves text and byte parameters and checks the reply type", () => {
  writeFileSync(
    join(dir, "consumer.mts"),
    `
import {decorate,transform_bytes} from "./native/index.js"
import {instantiate} from "./web/index.js"
const label:string=decorate("hello",(s,i)=>s+i)
const chunk:Uint8Array=transform_bytes(new Uint8Array(),data=>data.slice(1))
// @ts-expect-error A byte callback must return a byte view.
transform_bytes(new Uint8Array(),data=>data.length)
const web=await instantiate(new Uint8Array())
const out:string=web.decorate("",(s,n)=>s+n)
// @ts-expect-error A callback must return a string synchronously.
web.decorate("",async s=>s)
`,
  )
  execFileSync(
    process.execPath,
    [
      createRequire(import.meta.url).resolve("typescript/bin/tsc"),
      "--module",
      "nodenext",
      "--strict",
      "--noEmit",
      "--target",
      "es2022",
      "consumer.mts",
    ],
    { cwd: dir },
  )
})
