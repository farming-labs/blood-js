#!/usr/bin/env node
import { mkdirSync, readFileSync, statSync, watch, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { build, buildWasm } from "./index.js"

const help = `Compile Blood functions into a native Node.js addon.

  blood-js new <dir>
  blood-js build [entry.blood] [options]

The default entry is src/lib.blood. Only build sources you trust.

  -o, --out-dir <dir>  Write the addon, loaders and types here (default dist)
      --release        Build optimized code
      --wasm           Build a browser WebAssembly module instead of a Node addon
      --async <name>   Run one export on a worker and return a Promise (repeatable)
      --watch          Rebuild on save. Restart Node to load the new binary.
  -h, --help           Show this help
  -v, --version        Print the CLI version

Examples
  blood-js new math
  blood-js build math/src/lib.blood --release -o math/dist
  blood-js build image.blood --async resize --async encode`

class UsageError extends Error {}

function createProject(directory: string) {
  const root = resolve(directory)
  try {
    mkdirSync(root)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`${root} already exists. Choose a new directory.`, { cause: error })
    }
    throw error
  }

  mkdirSync(join(root, "src"))
  writeFileSync(
    join(root, "src/lib.blood"),
    `namespace math

pub fn add(a: i32, b: i32) -> i32 {
    a + b
}
`,
    { flag: "wx" },
  )
  writeFileSync(
    join(root, "test.mjs"),
    `import assert from "node:assert/strict"
import test from "node:test"
import { add } from "./dist/index.js"

test("add runs in Blood", () => {
  assert.equal(add(20, 22), 42)
})
`,
    { flag: "wx" },
  )
  writeFileSync(join(root, ".gitignore"), "dist/\n", { flag: "wx" })
  console.log(
    `Created ${root}. Run these commands in that directory.\n\n  blood-js build --release\n  node --test test.mjs`,
  )
}

function report(error: unknown) {
  console.error("blood-js: " + (error instanceof Error ? error.message : String(error)))
}

// Watch the parent because editors often replace a file with a new inode on save.
function watchEntry(entry: string, compile: () => void) {
  const file = resolve(entry)
  let last: string | undefined
  function rebuild() {
    try {
      const stat = statSync(file, { bigint: true, throwIfNoEntry: false })
      const revision = stat ? `${stat.ino}:${stat.mtimeNs}:${stat.size}` : "missing"
      if (revision === last) return
      last = revision
      compile()
    } catch (error) {
      report(error)
    }
  }
  const watcher = watch(dirname(file), (_, name) => {
    if (name === null || name === basename(file)) rebuild()
  })
  function close() {
    watcher.close()
    process.off("SIGINT", close)
    process.off("SIGTERM", close)
  }
  watcher.once("error", (error) => {
    close()
    report(error)
    process.exitCode = 1
  })
  process.once("SIGINT", close)
  process.once("SIGTERM", close)
  console.log(`Watching ${entry}. Restart Node after a rebuild.`)
  rebuild()
}

function main(args: string[]) {
  const [cmd, ...rest] = args
  if (!cmd || cmd === "--help" || cmd === "-h" || rest.includes("--help") || rest.includes("-h")) {
    console.log(help)
    return
  }
  if (cmd === "--version" || cmd === "-v") {
    console.log(
      JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version,
    )
    return
  }
  if (cmd === "new") {
    if (!rest[0] || rest.length !== 1 || rest[0].startsWith("-")) {
      throw new UsageError("Pass a new directory to `blood-js new <dir>`.")
    }
    return createProject(rest[0])
  }
  if (cmd !== "build") throw new UsageError(`Unknown command "${cmd}".`)

  const { positionals, values } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      "out-dir": { type: "string", short: "o" },
      release: { type: "boolean", default: false },
      async: { type: "string", multiple: true, default: [] },
      watch: { type: "boolean" },
      wasm: { type: "boolean" },
    },
  })
  if (positionals.length > 1 || positionals[0] === "")
    throw new UsageError("Pass one Blood entry file.")
  if (values["out-dir"] === "") throw new UsageError("Pass a directory to `--out-dir`.")
  if (values.async.includes("")) throw new UsageError("Pass a function name to `--async`.")
  if (values.wasm && values.async.length)
    throw new UsageError("Remove `--async` when building with `--wasm`.")
  const entry = positionals[0] ?? "src/lib.blood"
  const compile = () => {
    const options = {
      entry,
      ...(values["out-dir"] && { outDir: values["out-dir"] }),
      release: values.release,
    }
    const result = values.wasm ? buildWasm(options) : build({ ...options, async: values.async })
    console.log(`Built ${result.binary}`)
  }
  if (values.watch) watchEntry(entry, compile)
  else compile()
}

try {
  main(process.argv.slice(2))
} catch (error) {
  report(error)
  const usage =
    error instanceof UsageError ||
    (error as NodeJS.ErrnoException).code?.startsWith("ERR_PARSE_ARGS_")
  if (usage) console.error("Run `blood-js --help` for usage.")
  process.exitCode = usage ? 2 : 1
}
