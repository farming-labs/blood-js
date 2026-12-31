import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { collectArtifacts } from "@farming-labs/blood-js"
import { digest } from "../dist/artifacts.js"
import { renderNativePackage } from "../dist/loaders.js"
import { targetOf } from "../dist/targets.js"

// One synthetic section holds the tables and fake entry points. Never execute it.
function windows(machine) {
  const data = Buffer.alloc(1024)
  data.write("MZ")
  data.writeUInt32LE(128, 60)
  data.write("PE\0\0", 128)
  data.writeUInt16LE(machine, 132)
  data.writeUInt16LE(1, 134)
  data.writeUInt16LE(240, 148)
  data.writeUInt16LE(0x2022, 150)
  data.writeUInt16LE(0x20b, 152)
  data.writeUInt32LE(16, 260)
  const rva = (i) => 4096 + i - 512
  data.writeUInt32LE(rva(512), 264)
  data.writeUInt32LE(196, 268)
  data.writeUInt32LE(rva(768), 272)
  data.writeUInt32LE(40, 276)
  data.writeUInt32LE(512, 400)
  data.writeUInt32LE(4096, 404)
  data.writeUInt32LE(512, 408)
  data.writeUInt32LE(512, 412)
  data.writeUInt32LE(0x60000020, 428)
  data.writeUInt32LE(2, 532)
  data.writeUInt32LE(2, 536)
  data.writeUInt32LE(rva(568), 540)
  data.writeUInt32LE(rva(576), 544)
  data.writeUInt32LE(rva(584), 548)
  data.writeUInt32LE(rva(924), 568)
  data.writeUInt32LE(rva(944), 572)
  data.writeUInt32LE(rva(608), 576)
  data.writeUInt32LE(rva(640), 580)
  data.writeUInt16LE(1, 586)
  data.write("napi_register_module_v1", 608)
  data.write("node_api_module_get_api_version_v1", 640)
  data.writeUInt32LE(rva(864), 780)
  data.writeUInt32LE(rva(816), 784)
  data.writeUInt32LE(rva(888), 816)
  data.write("node.exe", 864)
  data.write("napi_create_string_utf8", 890)
  return data
}

test("Windows targets require PE32+ DLLs with Node imports and registration exports", () => {
  for (const [machine, arch] of [
    [0x8664, "x64"],
    [0xaa64, "arm64"],
  ]) {
    const value = windows(machine)
    assert.equal(targetOf(value), "win32-" + arch)
    for (const n of [0, 60, 127, 150, 300, 400, 511, 770, 1023])
      assert.equal(targetOf(value.subarray(0, n)), undefined)
    for (const [offset, number] of [
      [0, 0],
      [60, 0xffffffff],
      [128, 0],
      [132, 0x14c],
      [148, 64],
      [150, 2],
      [152, 0x10b],
      [260, 1],
      [260, 17],
      [264, 0],
      [268, 1],
      [272, 0],
      [276, 1],
      [400, 128],
      [408, 0xffffffff],
      [412, 0xffffffff],
      [428, 0],
      [532, 0xffffffff],
      [536, 0xffffffff],
      [540, 0],
      [544, 0],
      [548, 0],
      [568, 0],
      [568, 0xffffffff],
      [572, 4096],
      [580, 0xffffffff],
      [584, 2],
      [780, 0],
      [784, 0],
      [816, 0],
    ]) {
      const bad = Buffer.from(value)
      bad.writeUInt32LE(number, offset)
      assert.equal(targetOf(bad), undefined, "field at " + offset)
    }
    for (const offset of [608, 640, 864]) {
      const bad = Buffer.from(value)
      bad[offset] = 88
      assert.equal(targetOf(bad), undefined, "name at " + offset)
    }
  }
})

test("the collector checks Windows target metadata before replacing a combined package", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-pe-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function fixture(target, bytes) {
    const dest = join(dir, target)
    mkdirSync(dest, { recursive: true })
    const binary = "math." + target + ".node"
    const info = { binary, sourceHash: digest("math"), sha256: digest(bytes), exports: ["add"] }
    const files = renderNativePackage(
      "math",
      info.exports,
      "export declare function add(): number\n",
      info,
    )
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dest, name), text)
    writeFileSync(join(dest, binary), bytes)
    return dest
  }
  const x64 = windows(0x8664)
  const arm64 = windows(0xaa64)
  const inputs = [fixture("win32-x64", x64), fixture("win32-arm64", arm64)]
  const outDir = join(dir, "combined")
  const result = collectArtifacts({ inputs, outDir })
  assert.deepEqual(Object.keys(result.binaries), ["win32-arm64", "win32-x64"])
  assert.deepEqual(readFileSync(result.binaries["win32-arm64"]), arm64)
  for (const invalid of [arm64, x64.subarray(0, 1023)]) {
    fixture("win32-x64", invalid)
    assert.throws(() => collectArtifacts({ inputs, outDir }), {
      code: "ERR_BLOOD_ARTIFACT",
      message: /target or checksum/,
    })
    assert.deepEqual(readFileSync(result.binaries["win32-x64"]), x64)
  }
  assert.deepEqual(readdirSync(dir).sort(), ["combined", "win32-arm64", "win32-x64"])
})
