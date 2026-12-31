import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { build } from "@farming-labs/blood-js"
import { bufferAddons, checkSums, sumAddons, sumPairs } from "../bench/sums.mjs"
import {
  checkIndependent,
  snapshotCases,
  checkOwned,
  checkCopy,
  copyCases,
  copyPairs,
  checkInplace,
  inplaceCases,
} from "../bench/copy.mjs"
import { report, summarize, verdict } from "../bench/stats.mjs"

test("the native thread clock resolves short batches without discarding samples", async (t) => {
  const { nativeThreadClock } = await import("../bench/clock.mjs")
  const root = mkdtempSync(join(tmpdir(), "blood-clock-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const now = nativeThreadClock(root)
  const source = Buffer.alloc(4096, 42)
  const samples = []
  for (let i = 0; i < 64; i++) {
    const start = now()
    let sum = 0
    for (let j = 0; j < 256; j++) sum += Buffer.from(source)[j]
    samples.push((now() - start) / 256)
    assert.equal(sum, 42 * 256)
  }
  const stats = summarize({ rust: samples, blood: samples }, { rounds: 4, batches: 8 })
  assert.equal(stats.blood.ratio, 1)
  assert.ok(stats.blood.medianNs > 0)
})

test("paired benchmark keeps every sample and compares mirrored medians", () => {
  const stats = summarize(
    {
      rust: [20, 22, 21, 20, 500, 21, 40, 41, 42, 42, 41, 40],
      blood: [10, 11, 10, 10, 11, 10, 20, 21, 21, 20, 20, 20],
      before: [10, 15, 11, 16, 10, 15, 20, 30, 21, 30, 20, 30],
    },
    { rounds: 2, batches: 3 },
  )
  assert.equal(stats.rust.p95Ns, 500)
  assert.equal(stats.rust.medianNs, 40)
  assert.equal(stats.blood.ratio, 2.075)
  assert.equal(stats.rust.noiseP95, 0)
  assert.equal(stats.blood.noiseP95, 0)
  assert.equal(stats.before.noiseP95, 0.5)
  assert.equal(verdict(stats), "Blood faster")
  assert.equal(verdict(stats, "before"), "too unstable to attribute")
})

test("a regression is reported and invalid timing data is rejected", () => {
  const samples = { rust: [1, 1], blood: [2, 2] }
  const size = { rounds: 1, batches: 1 }
  assert.equal(verdict(summarize(samples, size)), "Blood slower")
  assert.throws(() => summarize(samples, { ...size, batches: 2 }))
  assert.throws(() => summarize({ ...samples, blood: [0, NaN] }, size))
})

test("byte sum comparisons keep the original and matched Rust loops distinct", () => {
  const rust = { sum: "ordinary", blocked: "rust blocks" }
  const blood = { sum: "plain", blocked: "blood blocks", dot: "vectors" }
  const calls = sumAddons(rust, blood)
  const samples = Object.fromEntries(Object.entries(calls).map(([key, api]) => [key, [api.sum]]))
  const { blocks, matched, vector } = sumPairs(samples)
  assert.deepEqual(blocks, { rust: ["ordinary"], before: ["plain"], blood: ["blood blocks"] })
  assert.deepEqual(matched, { rust: ["rust blocks"], before: ["plain"], blood: ["blood blocks"] })
  assert.deepEqual(vector, { rust: ["ordinary"], before: ["plain"], blood: ["vectors"] })
  assert.equal(matched.blood, blocks.blood)
  assert.equal(blocks.rust, vector.rust)
  assert.deepEqual(bufferAddons(rust, { ...blood, sumBytes: "byte sum" }), {
    rust: { sum: "rust blocks" },
    before: { sum: "blood blocks" },
    blood: { sum: "byte sum" },
  })
})

test("a 32-bit result cannot pass the byte sum controls", () => {
  const truncated = { sum: (bytes) => BigInt.asUintN(32, BigInt(bytes.length) * 255n) }
  assert.throws(() => checkSums({ truncated }), /truncated at 20000000 bytes/)
})

test("the native byte sum examples agree across block boundaries and vector tails", (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "blood-js-sums-"))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const { binary } = build({
    entry: join(import.meta.dirname, "../examples/sums.blood"),
    outDir,
    release: true,
  })
  const api = createRequire(import.meta.url)(binary)
  checkSums({
    plain: api,
    blocked: { sum: api.blocked },
    vector: { sum: api.dot },
    wide: { sum: api.sumBytes },
  })
  const bytes = Uint8Array.from({ length: 4130 }, (_, i) => i % 251)
  for (let n = 4096; n <= 4128; n++) {
    const view = bytes.subarray(1, n + 1)
    const expected = BigInt(view.reduce((total, byte) => total + byte, 0))
    for (const sum of [api.sum, api.blocked, api.dot, api.sumBytes])
      assert.equal(sum(view), expected)
  }
  for (const storage of [Buffer.alloc(545), new Uint8Array(545)]) {
    for (let i = 0; i < storage.length; i++) storage[i] = (i * 13 + 17) % 256
    for (let n = 0; n <= 512; n++) {
      const offset = 1 + (n % 31)
      const view = storage.subarray(offset, offset + n)
      const expected = BigInt(view.reduce((a, b) => a + b, 0))
      assert.equal(api.sumBytes(view), expected)
    }
    const view = storage.subarray(1, 514)
    view.fill(0)
    assert.equal(api.sumBytes(view), 0n)
    view[512] = 207
    assert.equal(api.sumBytes(view), 207n)
  }
})

test("the owned comparison rejects aliased results and transferable substitutes", () => {
  const sets = [{ bytes: Buffer.of(1, 2, 3) }]
  const repeated = Buffer.from(sets[0].bytes)
  assert.throws(() => checkOwned({ rust: { copy: () => repeated } }, sets), /independently owned/)
  const transferable = { copy: (bytes) => Buffer.from(new Uint8Array(bytes).buffer) }
  assert.throws(() => checkOwned({ rust: transferable }, sets), /backing store/)
})

test("the eager profile includes large offset copies and counts helper CPU", () => {
  const large = copyCases([[33554445, 1]]).at(-1)
  assert.equal(large.bytes.length, 33554445)
  assert.equal(large.bytes.byteOffset, 1)
  assert.equal(large.count, 1)
  const environment = {
    profile: "eager",
    cpuClock: "process.cpuUsage",
    warmups: 8,
    rounds: 1,
    batches: 1,
  }
  const times = summarize({ rust: [2, 2], blood: [1, 1], before: [3, 3] }, environment)
  const results = { [large.name]: { count: large.count, wall: times, cpu: times } }
  const text = report({ environment, results })
  assert.match(text, /Process CPU time/)
  assert.doesNotMatch(text, /Calling thread|defer page copies/)
  assert.match(text, /copy-33554445/)
})

test("snapshots require private external buffers and time the full read and overwrite", (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "blood-js-snapshot-bench-"))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const { binary } = build({
    entry: join(import.meta.dirname, "../examples/snapshot.blood"),
    outDir,
    release: true,
  })
  const api = createRequire(import.meta.url)(binary)
  const bytes = Buffer.alloc(8388625, 7).subarray(1, -3)
  bytes[12345] = 15
  const sets = [{ bytes, count: 1 }]
  checkIndependent({ rust: api, before: api, blood: api }, sets)
  assert.equal(bytes[12345], 15)
  const transferable = { copy: (bytes) => Buffer.from(new Uint8Array(bytes).buffer) }
  assert.throws(() => checkIndependent({ before: transferable }, sets), /backing store/)
  const cases = snapshotCases(sets)
  assert.deepEqual(
    cases.map(([name]) => name),
    ["read-8388621", "overwrite-8388621"],
  )
  for (const [, count, method, run, expected] of cases) {
    assert.equal(run(api[method], count), expected(count))
  }
  const [, count, , read, expected] = cases[0]
  assert.notEqual(
    read((input) => {
      const output = api.copy(input)
      output[12345] ^= 255
      return output
    }, count),
    expected(count),
  )
  let written
  cases[1][3]((input) => (written = api.copy(input)), count)
  assert.deepEqual(written, Buffer.alloc(bytes.length, 42))
  assert.equal(bytes[12345], 15)
})

test("both byte copy comparisons use the same Rust and baseline batches", () => {
  const { vector, slice } = copyPairs({ rust: [1], before: [2], blood: [3], slice: [4] })
  assert.deepEqual(vector, { rust: [1], before: [2], blood: [3] })
  assert.deepEqual(slice, { rust: [1], before: [2], blood: [4] })
  assert.equal(slice.rust, vector.rust)
  assert.equal(slice.before, vector.before)
  assert.throws(() => checkCopy({ copy: (bytes) => bytes }, [{ bytes: Buffer.of(42) }]), /alias/)
  assert.throws(() =>
    checkCopy({ copy: (bytes) => Buffer.alloc(bytes.length) }, [{ bytes: Buffer.of(42) }]),
  )
  checkCopy({ copy: (bytes) => Buffer.from(bytes) }, [{ bytes: Buffer.of(42) }])
})

test("in-place controls catch writes outside the view and short copies", () => {
  const sets = [{ bytes: Buffer.of(9, 4, 71, 81), count: 256 }]
  const api = {
    copyInto(source, target) {
      if (target.length < source.length) throw new RangeError()
      return BigInt(source.copy(target))
    },
    fill(target, value) {
      target.fill(value)
    },
  }
  checkInplace(api, sets)
  for (const [, count, key, run, expected] of inplaceCases(sets))
    assert.equal(run(api[key], count), expected(count))
  assert.throws(
    () =>
      checkInplace(
        {
          ...api,
          fill(target, value) {
            Buffer.from(target.buffer).fill(value)
          },
        },
        sets,
      ),
    { code: "ERR_ASSERTION" },
  )
  assert.throws(
    () =>
      checkInplace(
        {
          ...api,
          copyInto(source, target) {
            api.copyInto(source, target)
            return 0n
          },
        },
        sets,
      ),
    { code: "ERR_ASSERTION" },
  )
})
