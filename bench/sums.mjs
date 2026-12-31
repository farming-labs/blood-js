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

export function bufferAddons(rust, blood) {
  return {
    rust: { sum: rust.blocked },
    before: { sum: blood.blocked },
    blood: { sum: blood.sumBytes },
  }
}

export function bufferCases() {
  const mib = 1024 * 1024
  const cases = [
    [4096, 3000],
    [mib, 24],
    [8 * mib + 13, 3],
    [16 * mib + 13, 2],
    [32 * mib + 13, 1],
  ]
  const storage = Buffer.alloc(cases.at(-1)[0] + 4)
  for (let i = 0; i < storage.length; i++) storage[i] = i % 251
  const sets = []
  for (const [size, count] of cases) {
    const bytes = storage.subarray(1, size + 1)
    const expected = BigInt(bytes.reduce((sum, n) => sum + n, 0))
    sets.push({ name: "Buffer-" + size, bytes, expected, count })
  }
  for (const { bytes, expected, count } of sets.slice(0, 2))
    sets.push({
      name: "Uint8Array-" + bytes.length,
      bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length),
      expected,
      count,
    })
  return sets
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
