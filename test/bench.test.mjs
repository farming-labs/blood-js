import assert from "node:assert/strict"
import test from "node:test"
import { summarize, verdict } from "../bench/stats.mjs"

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
