import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { isMarkedAsUntransferable } from "node:worker_threads"

const [directory, target, kind = "owned"] = process.argv.slice(2)
const slice = kind === "snapshot" || kind === "eager"
assert.ok(kind === "owned" || slice)
assert.ok(directory && target, "Pass the combined package directory and expected native target.")
const root = resolve(directory)
const require = createRequire(import.meta.url)
const name = require(join(root, "package.json")).bloodJs.binaries[target]
assert.equal(name, kind + "." + target + ".node")
const cjs = require(root)
const esm = await import(pathToFileURL(join(root, "index.js")))
const direct = require(join(root, name))
assert.equal(esm.copy, direct.copy)
assert.equal(cjs.copy, direct.copy)
assert.deepEqual(cjs.copy(Buffer.alloc(0)), Buffer.alloc(0))
assert.throws(() => esm.copy(new Uint16Array(4)), { code: "ERR_INVALID_ARG_TYPE" })

const input = Buffer.alloc(8388625, 17).subarray(1, -3)
input[1] = 20
input[input.length - 2] = 22
const view = direct.copy(input).subarray(1, -1)
const other = cjs.copy(input)
assert.ok(Buffer.isBuffer(view))
assert.ok(isMarkedAsUntransferable(view.buffer))
assert.notEqual(view.buffer, other.buffer)
assert.deepEqual(view, input.subarray(1, -1))
if (slice) {
  assert.equal(esm.range, direct.range)
  assert.equal(cjs.range, direct.range)
  const range = direct.range(input, 1n, BigInt(input.length - 1))
  const full = cjs.range(input, 0n, BigInt(input.length))
  assert.ok(full instanceof Promise)
  input.fill(0)
  const [selected, saved] = await Promise.all([range, full])
  assert.ok(isMarkedAsUntransferable(saved.buffer))
  assert.deepEqual(saved, other)
  assert.equal(selected.byteOffset, 0)
  assert.equal(selected.buffer.byteLength, view.length)
  assert.ok(isMarkedAsUntransferable(selected.buffer))
  assert.deepEqual(selected, view)
  selected.fill(255)
  assert.equal(input[1], 0)
  assert.equal(saved[1], 20)
  assert.equal(view[0], 20)
}
input.fill(0)
other.fill(1)
globalThis.gc()
assert.equal(view[0] + view.at(-1), 42)
assert.ok(view.subarray(1, -1).equals(Buffer.alloc(view.length - 2, 17)))
view.fill(2)
assert.equal(other[1], 1)
console.log("Passed", kind, "buffers", target, process.version)
