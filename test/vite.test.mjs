import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { build, createServer } from "vite"
import { blood } from "@farming-labs/blood-js/vite"

const add = "namespace math\npub fn add(a: i32, b: i32) -> i32 { a + b }"
const subtract = add.replace("a + b", "a - b")

function project(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blood-js-vite-")))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, "test project")
  mkdirSync(root)
  writeFileSync(join(root, "package.json"), '{"type":"module"}')
  writeFileSync(join(root, "math.blood"), add)
  writeFileSync(join(root, "entry.mjs"), 'export { add } from "./math.blood"')
  return { root, configFile: false, logLevel: "silent" }
}

test("Vite emits relocatable native addons for SSR entries and dynamic imports", async (t) => {
  const config = project(t)
  const { root } = config
  writeFileSync(join(root, "other.blood"), subtract)
  writeFileSync(
    join(root, "entry.mjs"),
    `
    export { add } from "./math.blood"
    export const load = () => import("./other.blood")
  `,
  )
  await build({
    ...config,
    plugins: [blood({ async: ["add"] })],
    build: {
      ssr: "entry.mjs",
      rolldownOptions: {
        output: [
          {
            format: "es",
            entryFileNames: "server/app.mjs",
            chunkFileNames: "chunks/[name]-[hash].mjs",
          },
          {
            format: "cjs",
            entryFileNames: "server/app.cjs",
            chunkFileNames: "chunks/[name]-[hash].cjs",
          },
        ],
      },
    },
  })

  const cwd = join(root, "..", "deployed")
  renameSync(join(root, "dist"), cwd)
  rmSync(root, { recursive: true })
  const files = readdirSync(cwd, { recursive: true })
  assert.equal(files.filter((file) => file.endsWith(".node")).length, 2)
  assert.ok(files.some((file) => file.startsWith("chunks/") && file.endsWith(".mjs")))
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict"
    import { createRequire } from "node:module"
    import { add, load } from "./server/app.mjs"
    const cjs = createRequire(import.meta.url)("./server/app.cjs")
    assert.equal(cjs.add, add)
    assert.equal(await (await cjs.load()).add(20, 22), -2)
    const result = add(20, 22)
    assert.ok(result instanceof Promise)
    assert.equal(await result, 42)
    assert.equal(await (await load()).add(20, 22), -2)
  `,
    ],
    { cwd, env: { PATH: "", HOME: cwd } },
  )
})

const cache = createRequire(import.meta.url).cache

function devServer(config, plugin = blood()) {
  return createServer({
    ...config,
    plugins: [plugin],
    server: { middlewareMode: true, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
  })
}

test("Vite exposes runtime enums and constants through a server import", async (t) => {
  const config = project(t)
  for (const name of ["enums.blood", "constants.blood"])
    writeFileSync(
      join(config.root, name),
      readFileSync(new URL("../examples/" + name, import.meta.url)),
    )
  const server = await devServer(config)
  try {
    const api = await server.ssrLoadModule("/enums.blood")
    assert.equal(api.advance(api.Status.Waiting), "Ready")
    assert.equal(api.high(api.Priority.High), true)
    assert.ok(Object.isFrozen(api.Priority))
    const pages = await server.ssrLoadModule("/constants.blood")
    assert.deepEqual([pages.DEFAULT_SIZE, pages.MAX_TOTAL], [20, 1n << 40n])
  } finally {
    await server.close()
  }
})

function binaryFor(mod) {
  const binary = Object.values(cache).find(
    (m) => m.filename.endsWith(".node") && m.exports.add === mod.add,
  )
  assert.ok(binary)
  return binary.filename
}

function checkBuild(binary, present) {
  for (const file of [binary, join(dirname(binary), "index.cjs")]) {
    assert.equal(existsSync(file), present, file)
    assert.equal(Object.hasOwn(cache, file), present, file)
  }
}

test("Vite SSR retires replaced builds, keeps the last good edit and cleans up on close", async (t) => {
  const config = project(t)
  const server = await devServer(config)

  const binaries = []
  const retained = []
  let other
  try {
    writeFileSync(join(config.root, "other.blood"), add)
    other = binaryFor(await server.ssrLoadModule("/other.blood"))
    for (const [source, expected] of [
      [add, 42],
      ["namespace math\npub fn add<T>(a: T) -> T { a }", null],
      [subtract, -2],
      [add, 42],
    ]) {
      const file = join(config.root, "math.blood")
      writeFileSync(file, source)
      server.environments.ssr.moduleGraph.onFileChange(file)
      if (expected === null) {
        await assert.rejects(server.ssrLoadModule("/entry.mjs"), /generic/)
        checkBuild(binaries[0], true)
        assert.equal(retained[0](20, 22), 42)
        continue
      }
      const mod = await server.ssrLoadModule("/entry.mjs")
      assert.equal(mod.add(20, 22), expected)
      const binary = binaryFor(mod)
      checkBuild(binary, true)
      checkBuild(other, true)
      for (const old of binaries) checkBuild(old, false)
      binaries.push(binary)
      retained.push(mod.add)
    }
    assert.equal(new Set(binaries).size, 3)
  } finally {
    await server.close()
  }
  for (const binary of [...binaries, other]) checkBuild(binary, false)
  assert.deepEqual(
    retained.map((fn) => fn(20, 22)),
    [42, -2, 42],
  )
})

test("Vite keeps a pending transform loadable across edits", async (t) => {
  const config = project(t)
  const server = await devServer(config)
  const file = join(config.root, "math.blood")
  const delayed = join(config.root, "delayed.mjs")
  let old
  try {
    const ssr = server.environments.ssr
    const pending = await ssr.pluginContainer.load(file)
    writeFileSync(delayed, pending.code)
    writeFileSync(file, subtract)
    ssr.moduleGraph.onFileChange(file)
    const next = await server.ssrLoadModule("/entry.mjs")
    assert.equal(next.add(20, 22), -2)
    const original = await import(pathToFileURL(delayed).href)
    assert.equal(original.add(20, 22), 42)
    old = binaryFor(original)
  } finally {
    await server.close()
  }
  checkBuild(old, false)
})

test("Vite servers sharing a plugin release only their own addons", async (t) => {
  const config = project(t)
  const plugin = blood()
  const first = await devServer(config, plugin)
  try {
    const original = binaryFor(await first.ssrLoadModule("/entry.mjs"))
    const second = await devServer(config, plugin)
    let another
    try {
      another = binaryFor(await second.ssrLoadModule("/entry.mjs"))
      assert.notEqual(original, another)
      checkBuild(original, true)
    } finally {
      await second.close()
    }
    checkBuild(another, false)
    checkBuild(original, true)
  } finally {
    await first.close()
  }
})

test("Vite refuses native imports in browser and web worker builds", async (t) => {
  const config = project(t)
  for (const ssr of [false, true]) {
    await assert.rejects(
      build({
        ...config,
        plugins: [blood()],
        ssr: { target: ssr ? "webworker" : "node" },
        build: { ssr, rolldownOptions: { input: join(config.root, "entry.mjs") } },
      }),
      /Node SSR/,
    )
  }
})

test("different source files select their own async exports in Vite", async (t) => {
  const config = project(t)
  const { root } = config
  writeFileSync(
    join(root, "jobs.blood"),
    "namespace jobs\n/// @js async name=runJob\npub fn run_job(n:i32)->i32 { n+1 }",
  )
  writeFileSync(
    join(root, "entry.mjs"),
    'export {add} from "./math.blood"\nexport {runJob} from "./jobs.blood"',
  )
  await build({
    ...config,
    plugins: [blood()],
    build: {
      ssr: "entry.mjs",
      rolldownOptions: { output: { format: "es", entryFileNames: "app.mjs" } },
    },
  })
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {runJob,add} from "./dist/app.mjs"
    import assert from "node:assert/strict"
    assert.equal(add(20,22),42)
    const task=runJob(41)
    assert.ok(task instanceof Promise)
    assert.equal(await task,42)
  `,
    ],
    { cwd: root, env: { HOME: root, PATH: "" } },
  )
})
