import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, basename } from "node:path"
import { before, after, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createHash } from "node:crypto"
import { runInNewContext } from "node:vm"
import * as api from "@farming-labs/blood-js"
import { targetOf } from "../dist/targets.js"
import { platformTag } from "../dist/compiler.js"
import { renderNativePackage } from "../dist/loaders.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-artifacts-"))
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
const entry = fileURLToPath(new URL("../examples/math.blood", import.meta.url))
const require = createRequire(import.meta.url)
const inputs = [join(dir, "build")]
const outDir = join(dir, "combined")
let native
before(() => {
  native = api.build({ entry, async: ["sum"], outDir: inputs[0], release: true })
})
after(() => rmSync(dir, { recursive: true, force: true }))

test("assemble a host package from the CLI or API without a compiler", async () => {
  execFileSync(process.execPath, [cli, "artifacts", ...inputs, "-o", outDir], {
    env: { HOME: dir, PATH: "" },
  })
  const result = api.collectArtifacts({ inputs, outDir })
  assert.deepEqual(result.exports, ["add", "greet", "sum"])
  assert.deepEqual(result.binaries, { [platformTag()]: join(outDir, basename(native.binary)) })
  assert.deepEqual(readFileSync(result.types), readFileSync(native.types))
  assert.notEqual(native.binary, result.binaries[platformTag()])
  const esm = await import(pathToFileURL(result.esm))
  assert.equal(esm.add, require(result.cjs).add)
  assert.equal(esm.add, require(result.binaries[platformTag()]).add)
  assert.equal(esm.add(20, 22), 42)
  assert.equal(await esm.sum(Buffer.from([42])), 42n)
  assert.equal(spawnSync(process.execPath, [cli, "artifacts"]).status, 2)
  assert.equal(spawnSync(process.execPath, [cli, "artifacts", ...inputs, "--release"]).status, 2)
})

test("assembly refuses mixed, stale, tampered and linked inputs without touching good output", () => {
  const dest = join(dir, "safe")
  api.collectArtifacts({ inputs, outDir: dest })
  const snapshot = () =>
    Object.fromEntries(readdirSync(dest).map((n) => [n, readFileSync(join(dest, n))]))
  const baseline = snapshot()
  function reject(from) {
    assert.throws(() => api.collectArtifacts({ inputs: from, outDir: dest }), {
      code: "ERR_BLOOD_ARTIFACT",
    })
    assert.deepEqual(snapshot(), baseline)
  }
  reject([])
  reject([...inputs, ...inputs])
  reject([join(dir, "missing")])
  const link = join(dir, "link")
  symlinkSync(inputs[0], link)
  reject([link])
  for (const file of [
    "index.js",
    "index.d.ts",
    "index.cjs",
    "index.d.cts",
    basename(native.binary),
    "package.json",
  ]) {
    const copy = join(dir, "bad-" + file)
    cpSync(inputs[0], copy, { recursive: true })
    writeFileSync(join(copy, file), "throw new Error('do not execute this file')")
    reject([copy])
  }
  const linked = join(dir, "linked")
  cpSync(inputs[0], linked, { recursive: true })
  const binary = join(linked, basename(native.binary))
  rmSync(binary)
  symlinkSync(native.binary, binary)
  reject([linked])
  const mixed = join(dir, "mixed")
  const alternate = join(dir, "math.blood")
  writeFileSync(alternate, readFileSync(entry, "utf8").replace("a + b", "a - b"))
  api.build({ entry: alternate, outDir: mixed, async: ["sum"] })
  assert.throws(
    () => api.collectArtifacts({ inputs: [...inputs, mixed], outDir: dest }),
    /same source/i,
  )
  assert.deepEqual(snapshot(), baseline)
  assert.throws(() => api.collectArtifacts({ inputs, outDir: inputs[0] }), {
    code: "ERR_BLOOD_OUTPUT",
  })
  writeFileSync(join(dest, "keep"), "mine")
  assert.throws(() => api.collectArtifacts({ inputs, outDir: dest }), { code: "ERR_BLOOD_OUTPUT" })
  assert.equal(readFileSync(join(dest, "keep"), "utf8"), "mine")
})

function elf(machine, libc) {
  const data = Buffer.alloc(320)
  data.writeUInt32BE(0x7f454c46)
  data[4] = 2
  data[5] = 1
  data.writeUInt16LE(3, 16)
  data.writeUInt16LE(machine, 18)
  data.writeBigUInt64LE(64n, 32)
  data.writeUInt16LE(56, 54)
  data.writeUInt16LE(2, 56)
  data.writeUInt32LE(1, 64)
  data.writeBigUInt64LE(4096n, 80)
  data.writeBigUInt64LE(BigInt(data.length), 96)
  data.writeUInt32LE(2, 120)
  data.writeBigUInt64LE(176n, 128)
  data.writeBigUInt64LE(64n, 152)
  data.writeBigUInt64LE(5n, 176)
  data.writeBigUInt64LE(4352n, 184)
  data.writeBigUInt64LE(10n, 192)
  data.writeBigUInt64LE(64n, 200)
  data.writeBigUInt64LE(1n, 208)
  data.writeBigUInt64LE(1n, 216)
  data.write(libc, 257)
  return data
}

test("Mach-O selection distinguishes Intel and Apple silicon bundles from other file types", () => {
  const data = Buffer.alloc(32)
  data.writeUInt32LE(0xfeedfacf)
  data.writeUInt32LE(8, 12)
  data.writeUInt32LE(0x01000007, 4)
  assert.equal(targetOf(data), "darwin-x64")
  data.writeUInt32LE(0x0100000c, 4)
  assert.equal(targetOf(data), "darwin-arm64")
  assert.equal(targetOf(data.subarray(0, 31)), undefined)
  data.writeUInt32LE(7, 4)
  assert.equal(targetOf(data), undefined)
  data.writeUInt32LE(0x01000007, 4)
  for (const kind of [1, 2, 6]) {
    data.writeUInt32LE(kind, 12)
    assert.equal(targetOf(data), undefined)
  }
})

test("ELF selection checks the dynamic dependency and rejects ambiguous or truncated files", () => {
  for (const [machine, arch] of [
    [62, "x64"],
    [183, "arm64"],
  ]) {
    const gnu = elf(machine, "libc.so.6")
    const musl = elf(machine, "libc.so")
    assert.equal(targetOf(gnu), "linux-" + arch + "-gnu")
    assert.equal(targetOf(musl), "linux-" + arch + "-musl")
    gnu.write("libc.so", 288)
    assert.equal(targetOf(gnu), "linux-" + arch + "-gnu")
    gnu.writeBigUInt64LE(1n, 224)
    gnu.writeBigUInt64LE(32n, 232)
    assert.equal(targetOf(gnu), undefined)
    assert.equal(targetOf(elf(machine, "libfake.so")), undefined)
    for (const length of [0, 48, 65, 128, 223, 275])
      assert.equal(targetOf(musl.subarray(0, length)), undefined)
  }
})

test("a foreign header fixture tests packaging order and never executes as an addon", () => {
  const fixture = join(dir, "foreign")
  cpSync(inputs[0], fixture, { recursive: true })
  const info = JSON.parse(readFileSync(join(fixture, "package.json"), "utf8")).bloodJs
  const target = platformTag() === "linux-x64-gnu" ? "linux-arm64-gnu" : "linux-x64-gnu"
  const data = elf(target === "linux-x64-gnu" ? 62 : 183, "libc.so.6")
  rmSync(join(fixture, info.binary))
  info.binary = "math." + target + ".node"
  info.sha256 = createHash("sha256").update(data).digest("hex")
  const types = readFileSync(native.types, "utf8")
  const render = (declarations) => {
    for (const [name, text] of Object.entries(
      renderNativePackage("math", info.exports, declarations, info),
    ))
      writeFileSync(join(fixture, name), text)
  }
  render(types)
  writeFileSync(join(fixture, info.binary), readFileSync(native.binary))
  assert.throws(
    () => api.collectArtifacts({ inputs: [...inputs, fixture], outDir: join(dir, "broken") }),
    /target or checksum/,
  )
  writeFileSync(join(fixture, info.binary), data)
  render(types + "export declare function extra(): void\n")
  assert.throws(
    () => api.collectArtifacts({ inputs: [...inputs, fixture], outDir: join(dir, "broken") }),
    /same declarations/,
  )
  render(types)
  const multi = join(dir, "multi")
  const result = api.collectArtifacts({ inputs: [...inputs, fixture], outDir: multi })
  const reverse = api.collectArtifacts({ inputs: [fixture, ...inputs], outDir: multi })
  assert.deepEqual(result, reverse)
  assert.deepEqual(Object.keys(result.binaries), [target, platformTag()].sort())
  assert.equal(require(result.cjs).add(20, 22), 42)
  assert.deepEqual(readFileSync(result.binaries[target]), data)
  const other = api.collectArtifacts({ inputs: [fixture], outDir: join(dir, "other") })
  assert.throws(() => require(other.cjs), { code: "ERR_BLOOD_BINARY", message: /No native build/ })
})

test("the combined loader selects precisely one matching target or fails closed", () => {
  const binaries = {
    "android-arm64": "math.android-arm64.node",
    "darwin-arm64": "math.darwin-arm64.node",
    "darwin-x64": "math.darwin-x64.node",
    "win32-arm64": "math.win32-arm64.node",
    "win32-x64": "math.win32-x64.node",
    "linux-x64-gnu": "math.linux-x64-gnu.node",
    "linux-arm64-gnu": "math.linux-arm64-gnu.node",
    "linux-arm64-musl": "math.linux-arm64-musl.node",
    "linux-x64-musl": "math.linux-x64-musl.node",
  }
  const files = renderNativePackage("math", ["add"], "", { binaries })
  for (const [platform, arch, glibc, expected, sharedObjects] of [
    ["linux", "arm64", "2.39", "linux-arm64-gnu"],
    ["linux", "x64", "2.31", "linux-x64-gnu"],
    ["android", "arm64", undefined, "android-arm64"],
    ["android", "x64"],
    ["darwin", "arm64", undefined, "darwin-arm64"],
    ["linux", "x64", undefined, "linux-x64-musl", ["/lib/ld-musl-x86_64.so.1"]],
    ["linux", "arm64", undefined, "linux-arm64-musl", ["/lib/libc.musl-aarch64.so.1"]],
    ["linux", "x64"],
    ["darwin", "x64", undefined, "darwin-x64"],
    ["darwin", "ia32"],
    ["win32", "x64", undefined, "win32-x64"],
    ["win32", "arm64", undefined, "win32-arm64"],
    ["win32", "ia32"],
  ]) {
    const loaded = []
    const sandbox = {
      exports: {},
      __dirname: dir,
      process: {
        platform,
        arch,
        report: { getReport: () => ({ header: { glibcVersionRuntime: glibc }, sharedObjects }) },
      },
      require: (name) => {
        if (name === "node:path") return require(name)
        if (name === "node:fs") return { statSync: () => ({ isFile: () => true }) }
        loaded.push(basename(name))
        return { add: (a, b) => a + b }
      },
    }
    const load = () => runInNewContext(files["index.cjs"], sandbox)
    if (expected) {
      load()
      assert.equal(sandbox.exports.add(20, 22), 42)
      assert.deepEqual(loaded, [binaries[expected]])
    } else {
      assert.throws(load, { code: "ERR_BLOOD_BINARY" })
      assert.deepEqual(loaded, [])
    }
  }
})
