import assert from "node:assert/strict"

export function sumAddons(rust, blood) {
  return {
    rust,
    before: blood,
    blood: { sum: blood.blocked },
    matched: { sum: rust.blocked },
    dot: { sum: blood.dot },
  }
}

export function checkSums(addons) {
  const block = 8 * 1024 * 1024
  const lengths = [
    ...Array.from({ length: 98 }, (_, n) => n),
    block - 1,
    block,
    block + 1,
    2 * block + 1,
    20_000_000,
  ]
  const storage = new Uint8Array(lengths.at(-1) + 5)
  for (const n of lengths) {
    const input = storage.fill(255, 3, n + 3).subarray(3, n + 3)
    for (const [label, api] of Object.entries(addons))
      assert.equal(api.sum(input), BigInt(n) * 255n, label + " at " + n + " bytes")
  }
}

// Reuse the same measurements for comparisons that share an implementation.
export function sumPairs(samples) {
  const { rust, before, blood, matched, dot } = samples
  return {
    blocks: { rust, before, blood },
    matched: { rust: matched, before, blood },
    vector: { rust, before, blood: dot },
  }
}
