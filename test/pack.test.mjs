import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  accessSync,
  appendFileSync,
  constants,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

test("the builder tarball includes every runtime file and excludes unrelated local output", (t) => {
  const root = join(import.meta.dirname, "..")
  const tmp = mkdtempSync(join(tmpdir(), "blood-js-files-"))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const files = ["package.json", "README.md", "LICENSE"]
  for (const source of readdirSync(join(root, "src"))) {
    if (!source.endsWith(".ts")) continue
    const base = source.slice(0, -3)
    files.push("dist/" + base + ".js", "dist/" + base + ".d.ts")
  }
  for (const name of readdirSync(join(root, "native"))) {
    if (/\.(h|sh)$/.test(name)) files.push("native/" + name)
  }
  mkdirSync(join(tmp, "dist"))
  mkdirSync(join(tmp, "native"))
  for (const path of files) copyFileSync(join(root, path), join(tmp, path))
  for (const path of [
    "dist/old.js",
    "dist/example.node",
    "dist/debug.d.ts",
    "native/local.h",
    "native/test.bin",
  ]) {
    writeFileSync(join(tmp, path), "local build output")
  }
  const packed = execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--json"], {
    cwd: tmp,
    encoding: "utf8",
  })
  const [archive] = JSON.parse(packed)
  assert.equal(archive.name, "@farming-labs/blood-js")
  assert.deepEqual(archive.files.map(({ path }) => path).sort(), files.sort())
})

test("the packed CLI builds an addon that installs and runs with Node alone", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "blood-js-pack-"))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  function npm(cwd, ...args) {
    return execFileSync(
      "npm",
      [
        ...args,
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-update-notifier",
        "--cache",
        join(tmp, "cache"),
      ],
      { cwd, encoding: "utf8" },
    )
  }

  function pack(source) {
    const [packed] = JSON.parse(npm(source, "pack", "--json", "--pack-destination", tmp))
    return join(tmp, packed.filename)
  }

  function install(archive, name) {
    const project = join(tmp, name)
    mkdirSync(project)
    writeFileSync(join(project, "package.json"), '{"private":true}')
    npm(project, "install", archive)
    return project
  }

  const archive = pack(new URL("../", import.meta.url))
  const builder = install(archive, "builder")
  for (const name of ["android-arm64.sh", "darwin-x64.sh", "windows.sh", "windows-x64.h"]) {
    accessSync(join(builder, "node_modules/@farming-labs/blood-js/native", name))
  }
  writeFileSync(
    join(builder, "app.mts"),
    `
import { build, buildWasm, collectArtifacts, type NativeTarget } from "@farming-labs/blood-js"
const targets: NativeTarget[] = ["darwin-x64", "win32-arm64", "win32-x64", "android-arm64"]
const target: NativeTarget = "linux-x64-musl"
const linux: string = build({entry:"math.blood", target}).binary
// @ts-expect-error An ambiguous libc cannot identify a target.
build({entry:"math.blood", target:"linux-x64"})
const files: Record<string,string> = collectArtifacts({inputs:["native"],outDir:"combined"}).binaries
const native: string = build({ entry: "math.blood", async: ["add"] }).cjs
const browser: string = buildWasm({ entry: "math.blood" }).binary
`,
  )
  writeFileSync(
    join(builder, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        types: [],
        strict: true,
        module: "nodenext",
        target: "es2022",
        noEmit: true,
      },
      files: ["app.mts"],
    }),
  )
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc")
  execFileSync(process.execPath, [tsc], { cwd: builder, stdio: "inherit" })
  const cli = join(builder, "node_modules/.bin/blood-js")
  accessSync(cli, constants.X_OK)
  const check = execFileSync(cli, ["doctor"], { cwd: builder, encoding: "utf8" })
  assert.match(check, /\.node.*add\(20, 22\) = 42/)
  execFileSync(cli, ["new", "math"], { cwd: builder })
  const cwd = join(builder, "math")
  assert.equal(realpathSync(npm(cwd, "prefix").trim()), realpathSync(cwd))
  npm(cwd, "install", "--no-save", archive)
  accessSync(join(cwd, "node_modules/.bin/blood-js"), constants.X_OK)
  const env = { ...process.env, npm_config_offline: "true" }
  delete env.NODE_TEST_CONTEXT
  const options = { cwd, env, encoding: "utf8" }
  assert.equal(execFileSync("npm", ["run", "--silent", "dev"], options).trim(), "42")
  const result = execFileSync("npm", ["test"], options)
  assert.match(result, /Built .*\.node/)
  assert.match(result, /add runs in Blood/)

  for (const name of ["inplace", "events", "views", "references", "externals", "eager"]) {
    const source = readFileSync(new URL(`../examples/${name}.blood`, import.meta.url), "utf8")
    appendFileSync(join(cwd, "src/lib.blood"), "\n" + source.replace(/^namespace \w+\s*/, ""))
  }

  execFileSync(
    process.execPath,
    [
      "--import",
      "@farming-labs/blood-js/register",
      "--input-type=module",
      "-e",
      `
        import assert from "node:assert/strict"
        import { build } from "@farming-labs/blood-js"
        import { add, fill, copy } from "./src/lib.blood"
        const data = Buffer.alloc(2)
        const saved = copy(data)
        fill(data, 21)
        assert.deepEqual(saved, Buffer.of(0,0))
        assert.deepEqual(data, Buffer.of(21,21))
        assert.equal(add(20, 22), 42)
        build({ entry: "src/lib.blood", outDir: "async", async: ["add", "range"], release: true })
      `,
    ],
    { cwd },
  )

  execFileSync(cli, ["artifacts", "async", "-o", "combined"], { cwd })
  const combined = install(pack(join(cwd, "combined")), "multi")
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict"
    import { createRequire } from "node:module"
    import { add, range } from "math"
    const require=createRequire(import.meta.url)
    const {binaries}=require("./node_modules/math/package.json").bloodJs
    assert.equal(Object.keys(binaries).length,1)
    assert.equal(require("math").add,add)
    assert.equal(await add(20,22),42)
    const source=Buffer.of(0,20,22,0)
    const result=range(source,1n,3n)
    source.fill(42)
    assert.deepEqual(await result,Buffer.of(20,22))
  `,
    ],
    { cwd: combined, env: { HOME: combined, PATH: "" } },
  )

  const consumer = install(pack(join(cwd, "async")), "consumer")
  for (const file of ["index.d.ts", "index.d.cts"]) {
    accessSync(join(consumer, "node_modules/math", file))
  }
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        import assert from "node:assert/strict"
        import { createRequire } from "node:module"
        import { isMarkedAsUntransferable } from "node:worker_threads"
        import { add, copy, copyInto, extract, events, createReference, getReference, disposeReference, Counter } from "math"
        const input = Buffer.alloc(8388625, 17).subarray(1, -3)
        const output = copy(input)
        assert.ok(Buffer.isBuffer(output) && isMarkedAsUntransferable(output.buffer))
        assert.equal(output.byteOffset, 0)
        assert.equal(output.buffer.byteLength, input.length)
        input.fill(23)
        assert.deepEqual(output, Buffer.alloc(input.length, 17))
        output.fill(42)
        assert.deepEqual(input, Buffer.alloc(input.length, 23))
        const dst = Buffer.alloc(4)
        assert.equal(copyInto(Buffer.of(20,22),dst.subarray(1)),2n)
        assert.deepEqual(dst,Buffer.of(0,20,22,0))
        assert.deepEqual([...new Uint8Array(extract(new DataView(dst.buffer, dst.byteOffset+1, 2)))],[20,22])
        const item = {tag:"Sample",value:[1n<<63n, 1.5]}
        assert.deepEqual(events([item]),[item])
        const counter = Counter(20)
        const ref = createReference(counter)
        try {
          assert.equal(Counter.add(getReference(ref), 22),42)
        } finally {
          disposeReference(ref)
          Counter.dispose(counter)
        }
        const require = createRequire(import.meta.url)
        const { binary } = require("./node_modules/math/package.json").bloodJs
        assert.match(binary, /[.]node$/)
        assert.equal(add, require("math").add)
        const raw = require("./node_modules/math/" + binary)
        assert.equal(add, raw.add)
        assert.equal(copy, raw.copy)
        const result = add(20, 22)
        assert.ok(result instanceof Promise)
        assert.equal(await result, 42)
        const controller = new AbortController()
        const pending = add(20, 22, controller.signal)
        controller.abort()
        await assert.rejects(pending, {name:"AbortError",code:"ERR_BLOOD_CANCELLED"})
        assert.equal(await add(21, 21), 42)
        assert.throws(() => import.meta.resolve("@farming-labs/blood-js"), { code: "ERR_MODULE_NOT_FOUND" })
      `,
    ],
    { cwd: consumer, env: { HOME: consumer, PATH: "" } },
  )
})
