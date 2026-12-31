import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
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

test("Vite SSR loads edits from a new binary and removes temporary builds on close", async (t) => {
  const config = project(t)
  const server = await createServer({
    ...config,
    plugins: [blood()],
    server: { middlewareMode: true, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
  })

  const cache = createRequire(import.meta.url).cache
  const binaries = []
  try {
    for (const [source, expected] of [
      [add, 42],
      ["namespace math\npub fn add<T>(a: T) -> T { a }", null],
      [subtract, -2],
    ]) {
      const file = join(config.root, "math.blood")
      writeFileSync(file, source)
      server.environments.ssr.moduleGraph.onFileChange(file)
      if (expected === null) {
        await assert.rejects(server.ssrLoadModule("/entry.mjs"), /generic/)
        continue
      }
      const mod = await server.ssrLoadModule("/entry.mjs")
      assert.equal(mod.add(20, 22), expected)
      const binary = Object.values(cache).find(
        (m) => m.filename.endsWith(".node") && m.exports.add === mod.add,
      )
      assert.ok(binary)
      binaries.push(binary.filename)
    }
    assert.notEqual(binaries[0], binaries[1])
  } finally {
    await server.close()
  }
  for (const binary of binaries) assert.equal(existsSync(binary), false)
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
