import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { isMarkedAsUntransferable } from "node:worker_threads"

export function checkOwned(addons, sets) {
  const body = (path) => {
    const source = readFileSync(new URL(path, import.meta.url), "utf8")
    assert.match(source, /pub fn copy\(/)
    return source.slice(source.indexOf("pub fn copy("))
  }
  assert.equal(
    body("../examples/owned.blood"),
    body("copy.blood"),
    "Use the same Blood function for both ownership modes.",
  )
  checkIndependent(addons, sets, true)
}

export function checkIndependent(addons, sets, transferableBefore = false) {
  for (const { bytes } of sets) {
    const original = Buffer.from(bytes)
    for (const [name, api] of Object.entries(addons)) {
      const first = api.copy(bytes)
      const second = api.copy(bytes)
      assert.notEqual(
        first.buffer,
        second.buffer,
        name + " must return independently owned storage.",
      )
      for (const output of [first, second]) {
        assert.ok(Buffer.isBuffer(output))
        assert.equal(output.byteOffset, 0)
        assert.equal(output.buffer.byteLength, bytes.length)
        assert.equal(
          isMarkedAsUntransferable(output.buffer),
          !transferableBefore || name !== "before",
          name + " returned a different backing store kind.",
        )
        assert.ok(output.equals(original))
      }
      first.fill(255)
      assert.ok(bytes.equals(original))
      assert.ok(second.equals(original))
      bytes.fill(254)
      assert.ok(second.equals(original))
      original.copy(bytes)
    }
  }
}

export function copyCases(extra = []) {
  return [[4096, 256], [1048576, 2], [8388621, 1], ...extra].map(([size, count]) => {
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

export function snapshotCases(sets) {
  return sets.flatMap(({ bytes, count }) => [
    [
      "read-" + bytes.length,
      count,
      "copy",
      (fn, n) => {
        let matches = 0
        for (let i = 0; i < n; i++) if (fn(bytes).equals(bytes)) matches++
        return matches
      },
      (n) => n,
    ],
    [
      "overwrite-" + bytes.length,
      count,
      "copy",
      (fn, n) => {
        let total = 0
        for (let i = 0; i < n; i++) {
          const result = fn(bytes).fill(42)
          total += result.length + result[0] + result[result.length - 1]
        }
        return total
      },
      (n) => n * (bytes.length + 84),
    ],
  ])
}

export function copyPairs({ slice, ...vector }) {
  return { vector, slice: { ...vector, blood: slice } }
}

export function inplaceCases(sets) {
  return sets.flatMap(({ bytes, count }) => {
    const destination = Buffer.alloc(bytes.length + 4, 255).subarray(3, bytes.length + 3)
    return [
      [
        "copyInto-" + bytes.length,
        count,
        "copyInto",
        (fn, n) => {
          let total = 0
          for (let i = 0; i < n; i++)
            total += Number(fn(bytes, destination)) + destination[0] + destination.at(-1)
          return total
        },
        (n) => n * (bytes.length + bytes[0] + bytes.at(-1)),
      ],
      [
        "fill-" + bytes.length,
        count,
        "fill",
        (fn, n) => {
          let total = 0
          for (let i = 0; i < n; i++) {
            fn(destination, (i + 1) & 255)
            total += destination[0] + destination.at(-1)
          }
          return total
        },
        (n) => Array.from({ length: n }, (_, i) => 2 * ((i + 1) & 255)).reduce((a, b) => a + b, 0),
      ],
    ]
  })
}

export function checkInplace(api, sets) {
  assert.equal(api.copyInto(Buffer.alloc(0), Buffer.alloc(0)), 0n)
  for (const { bytes } of sets) {
    const source = Buffer.from(bytes)
    const storage = Buffer.alloc(bytes.length + 4, 251)
    const target = storage.subarray(3, -1)
    assert.throws(() => api.copyInto(bytes, target.subarray(1)))
    assert.ok(storage.every((b) => b === 251))
    assert.equal(api.copyInto(bytes, target), BigInt(bytes.length))
    assert.deepEqual(target, source)
    assert.deepEqual(bytes, source)
    api.fill(target, 77)
    assert.deepEqual(target, Buffer.alloc(bytes.length, 77))
    assert.deepEqual(storage.subarray(0, 3), Buffer.alloc(3, 251))
    assert.equal(storage.at(-1), 251)
  }
}
