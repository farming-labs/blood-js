import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import test from "node:test"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-cli-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function run(cwd, ...args) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" })
}

test("help and version run without a project and invalid usage exits 2", (t) => {
  const cwd = fixture(t)
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  assert.equal(run(cwd, "--version").stdout.trim(), version)
  for (const command of [[], ["new"], ["build"], ["doctor"]]) {
    const result = run(cwd, ...command, "--help")
    assert.equal(result.status, 0)
    assert.match(result.stdout, /blood-js/)
  }
  for (const args of [
    ["new"],
    ["new", "  "],
    ["new", "a", "b"],
    ["new", "app", "--release"],
    ["build", "--unknown"],
    ["build", "--async"],
    ["build", "a", "b"],
    ["doctor", "app.blood"],
    ["doctor", "--release"],
    ["compile"],
  ]) {
    const result = run(cwd, ...args)
    assert.equal(result.status, 2, args.join(" "))
    assert.match(result.stderr, /blood-js/)
  }
  assert.equal(run(cwd, "build", "missing.blood").status, 1)
})

test("doctor checks the host addon outside the current Blood project and cleans up", (t) => {
  const cwd = fixture(t)
  writeFileSync(join(cwd, "package.blood"), "broken project")
  const before = readdirSync(cwd)
  function doctor(overrides) {
    const result = spawnSync(process.execPath, [cli, "doctor"], {
      cwd,
      env: { ...process.env, TMPDIR: cwd, ...overrides },
      encoding: "utf8",
    })
    assert.deepEqual(readdirSync(cwd), before)
    return result
  }
  const ok = doctor()
  assert.equal(ok.status, 0, ok.stderr)
  assert.ok(ok.stdout.includes(process.version))
  assert.match(ok.stdout, /blood \d+\.\d+/i)
  assert.match(ok.stdout, /\.node.*add\(20, 22\) = 42/)
  for (const key of ["BLOOD_BIN", "NODE_INCLUDE_DIR", "CC"]) {
    const failure = doctor({ [key]: join(cwd, "missing") })
    assert.equal(failure.status, 1, failure.stderr)
    assert.match(failure.stderr, new RegExp(key))
    assert.doesNotMatch(failure.stdout, /= 42/)
  }
})

test("host builds resolve a relative BLOOD_CC before entering the temporary build", (t) => {
  const cwd = fixture(t)
  writeFileSync(
    join(cwd, "cc wrapper"),
    '#!/bin/sh\necho called > "$CC_MARKER"\nexec "$HOST_CLANG" "$@"\n',
    { mode: 0o755 },
  )
  const marker = join(cwd, "called")
  const cc = process.env.BLOOD_CC ?? "clang"
  const result = spawnSync(process.execPath, [cli, "doctor"], {
    cwd,
    env: {
      ...process.env,
      BLOOD_CC: "./cc wrapper",
      HOST_CLANG: cc.includes("/") ? resolve(cc) : cc,
      CC_MARKER: marker,
    },
    encoding: "utf8",
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(marker, "utf8").trim(), "called")
  assert.match(result.stdout, /\.node.*add\(20, 22\) = 42/)
})

test("new creates a runnable addon and leaves an existing directory untouched", (t) => {
  const cwd = fixture(t)
  const name = "demo app"
  const created = run(cwd, "new", name)
  assert.equal(created.status, 0, created.stderr)
  const dir = join(cwd, name)
  assert.match(created.stdout, /npm install\s+npm run dev\s+npm test/)
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
  assert.equal(pkg.private, true)
  assert.equal(pkg.type, "module")
  assert.deepEqual(pkg.devDependencies, { "@farming-labs/blood-js": version })
  assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /^node_modules\/$/m)
  const build = run(dir, "build", "--release")
  assert.equal(build.status, 0, build.stderr)
  assert.match(build.stdout, /\.node/)
  const env = { ...process.env }
  // Node skips nested test runners when it inherits the parent runner's marker.
  delete env.NODE_TEST_CONTEXT
  const results = execFileSync(process.execPath, ["--test", "test.mjs"], {
    cwd: dir,
    env,
    encoding: "utf8",
  })
  assert.match(results, /add runs in Blood/)
  const path = join(dir, "src/lib.blood")
  writeFileSync(path, "keep me")
  const conflict = run(cwd, "new", name)
  assert.equal(conflict.status, 1)
  assert.match(conflict.stderr, /already exists/)
  assert.equal(readFileSync(path, "utf8"), "keep me")
})

test("build accepts an alternate output directory and repeatable async exports", (t) => {
  const cwd = fixture(t)
  writeFileSync(
    join(cwd, "custom.blood"),
    "namespace custom\npub fn one() -> i32 { 1 }\npub fn two() -> i32 { 2 }",
  )
  const result = run(
    cwd,
    "build",
    "custom.blood",
    "-o",
    "build output",
    "--async",
    "one",
    "--async",
    "two",
  )
  assert.equal(result.status, 0, result.stderr)
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict"
    import { one, two } from "./build output/index.js"
    const a = one(), b = two()
    assert(a instanceof Promise && b instanceof Promise)
    assert.deepEqual(await Promise.all([a, b]), [1, 2])
  `,
    ],
    { cwd },
  )
})

test(
  "watch recovers from a bad edit and follows atomic file replacement",
  { timeout: 60_000 },
  async (t) => {
    const cwd = fixture(t)
    const entry = join(cwd, "math.blood")
    writeFileSync(entry, "namespace math\npub fn answer() -> i32 { 1 }")
    const child = spawn(process.execPath, [cli, "build", "math.blood", "--watch"], { cwd })
    t.signal.addEventListener("abort", () => child.kill(), { once: true })
    const exit = once(child, "exit")
    const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const errors = createInterface({ input: child.stderr })[Symbol.asyncIterator]()
    async function expectLine(lines, pattern) {
      for (;;) {
        const line = await lines.next()
        assert.equal(line.done, false, "watch exited before reporting " + pattern)
        if (pattern.test(line.value)) return
      }
    }
    try {
      await expectLine(output, /Built .*\.node/)
      writeFileSync(entry, "namespace math\npub fn bad<T>(x: T) -> T { x }")
      await expectLine(errors, /generic/i)
      writeFileSync(entry + ".tmp", "namespace math\npub fn answer() -> i32 { 42 }")
      renameSync(entry + ".tmp", entry)
      await expectLine(output, /Built .*\.node/)
      execFileSync(
        process.execPath,
        ["-e", "require('node:assert/strict').equal(require('./dist').answer(), 42)"],
        { cwd },
      )
    } finally {
      child.kill("SIGTERM")
      await exit
    }
  },
)
