import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { isMarkedAsUntransferable } from "node:worker_threads"

const [directory, target] = process.argv.slice(2)
assert.ok(directory && target, "Pass the combined transform directory and expected native target.")
const root = resolve(directory)
const require = createRequire(import.meta.url)
const direct = require(join(root, "transform." + target + ".node"))
const cjs = require(root)
const esm = await import(pathToFileURL(join(root, "index.js")))
assert.equal(esm.scale, direct.scale)
assert.equal(cjs.scale, direct.scale)
assert.deepEqual(cjs.withFirst(Buffer.of(1, 2), 42), Buffer.of(42, 2))
assert.deepEqual(esm.scale(new Float64Array(), 2), new Float64Array())
assert.throws(() => direct.scale(new Uint8Array(8), 2), { code: "ERR_INVALID_ARG_TYPE" })

const input = new Float64Array(1048580).fill(-0.5).subarray(1, -2)
input[1] = 21
const view = esm.scale(input, 2).subarray(1)
assert.equal(view.buffer.byteLength, input.byteLength)
assert.ok(isMarkedAsUntransferable(view.buffer))
assert.equal(input[1], 21)
input.fill(0)
globalThis.gc()
assert.equal(view[0], 42)
assert.equal(view.at(-1), -1)
view.fill(7)
assert.equal(input[1], 0)
console.log("Passed moved numeric vectors", target, process.version)
