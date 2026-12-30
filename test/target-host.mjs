import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

// This consumer travels with the combined math build. It needs only Node.
const [directory, target] = process.argv.slice(2)
assert.ok(directory && target, "Pass the combined math directory and expected native target.")
const root = resolve(directory)
const require = createRequire(import.meta.url)
const { bloodJs } = require(join(root, "package.json"))
const name = bloodJs.binaries[target]
assert.equal(name, "math." + target + ".node")
const cjs = require(root)
const esm = await import(pathToFileURL(join(root, "index.js")))
const direct = require(join(root, name))
assert.equal(direct.add, cjs.add)
assert.equal(direct.sum, esm.sum)
assert.equal(esm.add(20, 22), 42)
assert.equal(cjs.greet("ሰላም\0海"), "Hello, ሰላም\0海!")
assert.throws(() => direct.add(1, "x"), { code: "ERR_INVALID_ARG_TYPE" })
const bytes = Uint8Array.of(0, 20, 22, 0)
const pending = direct.sum(bytes.subarray(1, 3))
assert.ok(pending instanceof Promise)
bytes.fill(0)
assert.equal(await pending, 42n)
await assert.rejects(cjs.sum(new Uint8Array(), AbortSignal.abort()), {
  code: "ERR_BLOOD_CANCELLED",
})
assert.equal(await esm.sum(Uint8Array.of(1, 2, 3)), 6n)
console.log("Passed", target, process.version)
