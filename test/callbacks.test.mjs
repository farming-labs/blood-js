import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, after, before } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "blood-js"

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
