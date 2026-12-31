import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { targetOf } from "../dist/targets.js"

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
const entry = fileURLToPath(new URL("../examples/math.blood", import.meta.url))

// Model a stripped NDK shared object. No section headers are needed at runtime.
function android() {
  const data = Buffer.alloc(544)
  data.writeUInt32BE(0x7f454c46)
  data[4] = 2
  data[5] = 1
  data.writeUInt16LE(3, 16)
  data.writeUInt16LE(183, 18)
  data.writeBigUInt64LE(64n, 32)
  data.writeUInt16LE(56, 54)
  data.writeUInt16LE(3, 56)
  data.writeUInt32LE(1, 64)
  data.writeBigUInt64LE(4096n, 80)
  data.writeBigUInt64LE(BigInt(data.length), 96)
  data.writeUInt32LE(2, 120)
  data.writeBigUInt64LE(232n, 128)
  data.writeBigUInt64LE(80n, 152)
  data.writeUInt32LE(4, 176)
  data.writeBigUInt64LE(392n, 184)
  data.writeBigUInt64LE(152n, 208)
  data.writeBigUInt64LE(5n, 232)
  data.writeBigUInt64LE(4416n, 240)
  data.writeBigUInt64LE(10n, 248)
  data.writeBigUInt64LE(64n, 256)
  data.writeBigUInt64LE(1n, 264)
  data.writeBigUInt64LE(1n, 272)
  data.writeBigUInt64LE(1n, 280)
  data.writeBigUInt64LE(17n, 288)
  data.write("libc.so", 321)
  data.write("libdl.so", 337)
  data.writeUInt32LE(8, 392)
  data.writeUInt32LE(132, 396)
  data.writeUInt32LE(1, 400)
  data.write("Android\0", 404)
  data.writeUInt32LE(28, 412)
  return data
}

test("Android ARM64 needs an NDK note and cannot be mistaken for Linux musl", () => {
  assert.equal(targetOf(android()), "android-arm64")
  for (const [offset, value] of [
    [18, 62],
    [176, 0],
    [184, 0xffffffff],
    [208, 151],
    [392, 0xffffffff],
    [396, 0xffffffff],
    [396, 1],
    [400, 7],
    [404, 0],
    [412, 21],
  ]) {
    const bad = android()
    bad.writeUInt32LE(value, offset)
    assert.equal(targetOf(bad), undefined, "field at " + offset)
  }
  for (const lib of ["libx.so", "libc.so.6", "libc.musl-aarch64.so.1"]) {
    const bad = android()
    bad.fill(0, 321, 383)
    bad.write(lib, 321)
    assert.equal(targetOf(bad), undefined, lib)
  }
  assert.equal(targetOf(android().subarray(0, 543)), undefined)
})

test("Android cross builds reject an absent, incomplete or ambiguous NDK before invoking Blood", (t) => {
  const root = mkdtempSync(join(tmpdir(), "blood-android-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const version of ["26.1.0", "27.0.0"])
    mkdirSync(join(root, "ndk", version), { recursive: true })
  const base = {
    ...process.env,
    ANDROID_HOME: "",
    ANDROID_SDK_ROOT: "",
    ANDROID_NDK_HOME: "",
    ANDROID_NDK_ROOT: "",
    BLOOD_BIN: join(root, "missing"),
  }
  for (const options of [
    {},
    { ANDROID_NDK_HOME: root },
    { ANDROID_NDK_ROOT: root },
    { ANDROID_HOME: root },
    { ANDROID_SDK_ROOT: root },
    { ANDROID_NDK_HOME: join(root, "missing"), ANDROID_HOME: root },
  ]) {
    const result = spawnSync(
      process.execPath,
      [cli, "build", entry, "--target", "android-arm64", "-o", join(root, "out")],
      { env: { ...base, ...options }, encoding: "utf8" },
    )
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /ANDROID_NDK_HOME/)
    if (options.ANDROID_NDK_HOME || options.ANDROID_NDK_ROOT) assert.match(result.stderr, /clang/)
    else if (options.ANDROID_HOME || options.ANDROID_SDK_ROOT)
      assert.match(result.stderr, /multiple/i)
    assert.deepEqual(readdirSync(root), ["ndk"])
  }
})
