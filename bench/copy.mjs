import assert from "node:assert/strict"

export function copyCases() {
  return [
    [4096, 256],
    [1048576, 2],
    [8388621, 1],
  ].map(([size, count]) => {
    const storage = Buffer.alloc(size + 4)
    for (let i = 0; i < storage.length; i++) storage[i] = i % 251
    return { name: "copy-" + size, bytes: storage.subarray(1, size + 1), count }
  })
}

export function checkCopy(api, sets) {
  assert.deepEqual(api.copy(Buffer.alloc(0)), Buffer.alloc(0))
  for (const { bytes } of sets) {
    const original = Buffer.from(bytes)
    const result = api.copy(bytes)
    assert.ok(Buffer.isBuffer(result))
    assert.deepEqual(result, original)
    result[0] ^= 255
    assert.deepEqual(bytes, original, "A copy must not alias or change its input.")
  }
}

export function copyPairs({ slice, ...vector }) {
  return { vector, slice: { ...vector, blood: slice } }
}
