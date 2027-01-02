import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { createInterface } from "node:readline"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createServer } from "vite"
import { build, buildWasm } from "@farming-labs/blood-js"
import { blood } from "@farming-labs/blood-js/vite"

const require = createRequire(import.meta.url)
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blood-js-workspace-")))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, "test project")
  cpSync(new URL("../examples/workspace", import.meta.url), root, { recursive: true })
  const entry = join(root, "app/src/lib.blood")
  const dependency = join(root, "lib/scale/lib.blood")
  const outDir = join(root, "app/dist")
  const original = readFileSync(dependency, "utf8")
  function change(value) {
    writeFileSync(dependency + ".tmp", original.replace("top / bottom", "top / bottom + " + value))
    renameSync(dependency + ".tmp", dependency)
  }
  return { root, dir, entry, dependency, outDir, change }
}

test("build packages offline without changing the original workspace or binding sibling functions", async (t) => {
  const { root, dir, entry, dependency } = fixture(t)
  const lock = join(root, "package.lock")
  writeFileSync(lock, "Lock { deps: [] }\n")
  const snapshot = () =>
    Object.fromEntries(
      readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => [join(d.parentPath, d.name), readFileSync(join(d.parentPath, d.name))]),
    )
  const before = snapshot()
  const built = build({ entry, outDir: join(dir, "native"), release: true, async: ["fahrenheit"] })
  assert.deepEqual(built.exports, ["fahrenheit", "warmest", "Station"])
  assert.ok(built.sources.includes(dependency))
  assert.ok(built.sources.includes(lock))
  assert.ok(built.sources.includes(join(root, "app/src/convert.blood")))
  assert.ok(built.sources.includes(join(root, "lib/measure/package.blood")))
  assert.ok(built.sources.includes(join(root, "workspace.blood")))
  const addon = require(built.binary)
  assert.equal(await addon.fahrenheit(10), 50)
  const readings = [
    { station: "Adama", celsius: 24 },
    { station: "Dire Dawa", celsius: 31, sky: "Cloudy" },
  ]
  assert.deepEqual(addon.warmest(readings), readings[1])
  const station = new addon.Station("Adama")
  assert.deepEqual([station.warmest, station.add(24), station.add(31, "Cloudy")], [null, 1, 2])
  assert.deepEqual(station.warmest, { station: "Adama", celsius: 31, sky: "Cloudy" })
  const web = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  assert.deepEqual(web.sources, built.sources)
  const m = await (await import(pathToFileURL(web.esm))).instantiate(readFileSync(web.binary))
  assert.equal(m.fahrenheit(10), 50)
  assert.deepEqual(m.warmest(readings), readings[1])
  const source = execFileSync(
    process.execPath,
    [
      "--import",
      "@farming-labs/blood-js/register",
      "--input-type=module",
      "-e",
      `import {fahrenheit} from ${JSON.stringify(pathToFileURL(entry).href)}
      console.log(fahrenheit(10))`,
    ],
    { encoding: "utf8" },
  )
  assert.equal(source.trim(), "50")
  assert.deepEqual(snapshot(), before)
})

test("transitive edits change the source hash and failed builds preserve the existing addon", (t) => {
  const { root, dir, entry, dependency, outDir, change } = fixture(t)
  const readHash = (path) =>
    JSON.parse(readFileSync(join(path, "package.json"), "utf8")).bloodJs.sourceHash
  const first = build({ entry, outDir })
  const original = readHash(outDir)
  const copy = join(dir, "second")
  cpSync(root, copy, { recursive: true })
  const other = build({ entry: join(copy, relative(root, entry)), outDir: join(copy, "another") })
  assert.equal(readHash(other.outDir), original)
  const binary = readFileSync(first.binary)
  writeFileSync(dependency, "namespace scale\npub fn broken( {")
  assert.throws(() => build({ entry, outDir }), /scale|broken/)
  assert.deepEqual(readFileSync(first.binary), binary)
  assert.equal(readHash(outDir), original)
  change(1)
  const last = build({ entry, outDir })
  assert.notEqual(readHash(last.outDir), original)
  assert.equal(require(last.binary).fahrenheit(10), 51)
})

test("a mistake in a project shows the message of Blood", (t) => {
  const { entry, dependency, outDir } = fixture(t)
  const head = "namespace scale\npub fn ratio(value: i32, top: i32, bottom: i32) -> i32 "
  for (const [body, error] of [
    ["{ value * }", "syntax_error: expected right operand"],
    ["{ missing }", "unbound_name: missing"],
  ]) {
    writeFileSync(dependency, head + body)
    assert.throws(() => build({ entry, outDir }), {
      code: "ERR_BLOOD_BUILD",
      message: new RegExp(
        `\\n\\[load\\] rejected ${error}.*\\n --> lib/scale/lib\\.blood:2:\\d+\\n`,
      ),
    })
  }
})

test("a single package can expose an entry namespace distinct from its package name", (t) => {
  const { dir } = fixture(t)
  const pin = execFileSync(process.env.BLOOD_BIN ?? "blood", ["--version"], {
    encoding: "utf8",
  }).match(/\d+\.\d+\.\d+/)[0]
  const manifest = `Package {
    // grants: [] toolchain: "0.0.0"
    toolchain: "${pin}", name: "arithmetic", grants: []
    caps: [.Clock]
  }`
  writeFileSync(join(dir, "package.blood"), manifest)
  const entry = join(dir, "api.blood")
  writeFileSync(entry, "namespace numbers\npub fn value()->i32 { helpers.value() }")
  writeFileSync(join(dir, "helper.blood"), "namespace helpers\npub fn value()->i32 { 42 }")
  const { binary } = build({ entry, outDir: join(dir, "dist") })
  assert.equal(require(binary).value(), 42)
  assert.equal(readFileSync(join(dir, "package.blood"), "utf8"), manifest)
})

test("an isolated source ignores unrelated packages above its repository and beside the output", (t) => {
  const { dir, root, outDir } = fixture(t)
  writeFileSync(join(dir, "package.blood"), "invalid outer package")
  writeFileSync(join(root, "app/src/unrelated.blood"), "invalid destination source")
  const repo = join(dir, "isolated")
  mkdirSync(join(repo, ".git"), { recursive: true })
  const entry = join(repo, "answer.blood")
  writeFileSync(entry, "namespace answer\npub fn value()->i32 { 42 }")
  const built = build({ entry, outDir })
  assert.deepEqual(built.sources, [entry])
  assert.equal(require(built.binary).value(), 42)
})

test("project mode refuses linked sources and undeclared workspace members", (t) => {
  const { root, dir, entry, dependency, outDir } = fixture(t)
  const other = join(dir, "real.blood")
  renameSync(dependency, other)
  symlinkSync(other, dependency)
  assert.throws(() => build({ entry, outDir }), /regular|symbolic|symlink|link/i)
  rmSync(dependency)
  renameSync(other, dependency)
  writeFileSync(join(root, "workspace.blood"), 'Workspace { members:["lib/*"] }')
  assert.throws(() => build({ entry, outDir }), /workspace|member/i)
})

test("project mode refuses new capabilities, missing locks and entries outside src", (t) => {
  const { root, entry, outDir } = fixture(t)
  const pkg = join(root, "lib/scale/package.blood")
  const original = readFileSync(pkg)
  writeFileSync(pkg, 'Package {name:"scale", caps: [.Clock]}')
  assert.throws(() => build({ entry, outDir }), /capability .Clock/)
  writeFileSync(pkg, 'Package {name:"scale", deps: [Dep { name:"csv", source:.Blood }]}')
  assert.throws(() => build({ entry, outDir }), /package.lock.*blood pkg lock/)
  writeFileSync(pkg, original)
  const outside = join(root, "app/other.blood")
  writeFileSync(outside, "namespace hidden\npub fn value()->i32 { 42 }")
  assert.throws(() => build({ entry: outside, outDir }), /outside its package sources/)
})

test(
  "CLI watch rebuilds after an invalid dependency and an atomic save",
  { timeout: 60_000 },
  async (t) => {
    const { root, entry, dependency, change } = fixture(t)
    const child = spawn(process.execPath, [cli, "build", entry, "--watch"], { cwd: root })
    t.signal.addEventListener("abort", () => child.kill(), { once: true })
    const exit = once(child, "exit")
    const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const errors = createInterface({ input: child.stderr })[Symbol.asyncIterator]()
    async function line(lines, regex) {
      for (;;) {
        const row = await lines.next()
        assert.equal(row.done, false)
        if (regex.test(row.value)) return
      }
    }
    try {
      await line(output, /Built .*\.node/)
      writeFileSync(dependency, "namespace scale\npub fn broken( {")
      await line(errors, /blood-js:/)
      change(2)
      await line(output, /Built .*\.node/)
      assert.equal(require(join(root, "dist")).fahrenheit(10), 52)
    } finally {
      child.kill()
      await exit
    }
  },
)

test("Vite invalidates a source import after a transitive workspace edit", async (t) => {
  const { root, dependency, change } = fixture(t)
  writeFileSync(join(root, "entry.mjs"), 'export {fahrenheit} from "./app/src/lib.blood"')
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [blood()],
    server: { middlewareMode: true, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
  })
  try {
    assert.equal((await server.ssrLoadModule("/entry.mjs")).fahrenheit(10), 50)
    change(3)
    server.environments.ssr.moduleGraph.onFileChange(dependency)
    assert.equal((await server.ssrLoadModule("/entry.mjs")).fahrenheit(10), 53)
  } finally {
    await server.close()
  }
})

test("Vite exports the functions of a new file", { timeout: 60_000 }, async (t) => {
  const { root, entry } = fixture(t)
  const source = readFileSync(entry, "utf8")
  writeFileSync(entry, source.replace("namespace", "/// @js export weather.extra\nnamespace"))
  const extra = (name) => {
    const file = join(root, `app/src/${name}.blood`)
    writeFileSync(file, `namespace weather.extra\npub fn ${name}() -> u32 { 1 }\n`)
    return file
  }
  extra("first")
  writeFileSync(join(root, "entry.mjs"), 'export * from "./app/src/lib.blood"')
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [blood()],
    server: { middlewareMode: true, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => server.close())
  const before = Object.keys(await server.ssrLoadModule("/entry.mjs"))
  assert.ok(before.includes("first"))
  const reload = once(server.environments.ssr.hot.api.outsideEmitter, "send")
  server.watcher.emit("add", extra("second"))
  await reload
  const after = Object.keys(await server.ssrLoadModule("/entry.mjs"))
  assert.deepEqual(after.sort(), [...before, "second"].sort())
})
