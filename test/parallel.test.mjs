import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"
import { renderBridge } from "../dist/bridge.js"

const entry = fileURLToPath(new URL("../examples/parallel.blood", import.meta.url))
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-parallel-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// Blood reads the native process environment, which can differ from process.env after startup.
function run(binary, checks) {
  const program = `
    import assert from "node:assert/strict"
    import { createHook } from "node:async_hooks"
    import { getEventListeners } from "node:events"
    import { createRequire } from "node:module"
    const addon = createRequire(import.meta.url)(process.argv[1])
    ${checks}
  `
  execFileSync(process.execPath, ["--input-type=module", "-e", program, binary], {
    env: { ...process.env, BLOOD_THREADS: "2" },
  })
}

function reference(xs, cy, limit) {
  return Uint32Array.from(xs, (cx) => {
    let x = 0,
      y = 0,
      steps = 0
    while (steps < limit && x * x + y * y <= 4) {
      const next = x * x - y * y + cx
      y = 2 * x * y + cy
      x = next
      steps++
    }
    return steps
  })
}

test("a native task export schedules one Node job and returns ordered CPU results", (t) => {
  const dir = fixture(t)
  const built = build({ entry, outDir: join(dir, "native"), release: true })
  assert.match(
    generateTypes({ entry }),
    /escapeCounts\(.*Float64Array.*AbortSignal.*\): Promise<globalThis\.Uint32Array>/,
  )
  run(
    built.binary,
    `
  ${reference}
  const { escapeCounts } = addon
  const input = Float64Array.from({ length: 4098 }, (_, i) => (i - 1) / 1024 - 2)
  const xs = input.subarray(1, -1)
  const expected = reference(xs, 0, 512)
  const jobs = []
  const hook = createHook({
    init: (_, type) => {
      if (type.startsWith("blood:")) jobs.push(type)
    },
  }).enable()
  let pending
  try {
    pending = escapeCounts(xs, 0, 512)
    input.fill(0)
  } finally {
    hook.disable()
  }
  assert.deepEqual(jobs, ["blood:escapeCounts"])
  assert.ok(pending instanceof Promise)
  const first = await Promise.race([pending, Promise.resolve("JS ran")])
  assert.equal(first, "JS ran")
  assert.deepEqual(await pending, expected)

  assert.deepEqual(await escapeCounts(new Float64Array(), 0, 512), new Uint32Array())
  await assert.rejects(escapeCounts(new Float32Array(1), 0, 512), { code: "ERR_INVALID_ARG_TYPE" })
  const samples = Float64Array.of(-3, -1, 0, 2, 3)
  await Promise.all(
    [0, 0.25, 0.5, 1].map(async (y) => {
      assert.deepEqual(await escapeCounts(samples, y, 40), reference(samples, y, 40))
    }),
  )

  const cancelled = { name: "AbortError", code: "ERR_BLOOD_CANCELLED" }
  await assert.rejects(escapeCounts(samples, 0, 40, AbortSignal.abort()), cancelled)
  const controller = new AbortController()
  const stopped = escapeCounts(xs, 0, 512, controller.signal)
  controller.abort()
  await assert.rejects(stopped, cancelled)
  assert.equal(getEventListeners(controller.signal, "abort").length, 0)
  assert.deepEqual(await escapeCounts(samples, 0, 40), reference(samples, 0, 40))
  `,
  )
  assert.throws(() => buildWasm({ entry, outDir: join(dir, "wasm") }), { code: "ERR_BLOOD_ASYNC" })
})

test("scheduler access is explicit, scoped to task calls and limited to CPU work", () => {
  const source = readFileSync(entry, "utf8")
  const plain = "pub fn normal() -> i32 { 42 }"
  const { manifest, bridge } = renderBridge(parseModule(source + "\n" + plain))
  assert.match(manifest, /caps: \[\.Scheduler\]/)
  assert.equal(bridge.match(/std\.tasks\.PoolTasks/g).length, 1)
  assert.match(renderBridge(parseModule("namespace simple\n" + plain)).manifest, /caps: \[\]/)
  for (const invalid of [
    source.replace("async tasks", "tasks"),
    source.replace("async tasks", "async tasks tasks"),
    source.replace("async tasks", "async"),
    source.replace("needs { std.tasks.Tasks }", ""),
    source.replace("std.tasks.Tasks", "std.tasks.PoolTasks"),
    source.replace("std.tasks.Tasks", "std.tasks.Tasks, std.sys.Fs"),
    source.replace("xs: [f64]", "xs: f64 -> f64"),
    source.replace("async tasks", "await tasks").replace("xs: [f64]", "xs: f64 -> f64"),
    `namespace counters
pub struct Counter { pub value: i32 }
pub fn Counter.new() -> Counter { Counter { value: 0 } }
/// @js async tasks
pub fn Counter.read(c: Counter) -> i32 needs { std.tasks.Tasks } { c.value }`,
  ])
    assert.throws(() => parseModule(invalid, "bad.blood"), /bad\.blood:\d+:\d+:/)
})

test("a project authorizes its scheduler and recovers from declared errors and task traps", (t) => {
  const dir = fixture(t)
  const manifest = join(dir, "package.blood")
  const file = join(dir, "limits.blood")
  writeFileSync(
    file,
    `namespace limits
@derive(Show)
pub enum Fault { BadWidth }

/// @js async tasks types=i32
pub fn checked<T: Clone>(value: T, pair: bool) -> T needs { std.tasks.Tasks } fails { Fault } {
    if pair != (std.tasks.Tasks.width() == 2) { fail .BadWidth }
    value.clone()
}

/// @js async tasks
pub fn positive(xs: [i32]) -> Vec<i32> needs { std.tasks.Tasks } {
    std.tasks.par_map(xs) { n => assert n > 0; n }
}
`,
  )
  const compile = () => build({ entry: file, outDir: join(dir, "built") })
  writeFileSync(manifest, 'Package {name:"limits", caps: []}')
  assert.throws(compile, { code: "ERR_BLOOD_PROJECT", message: /Scheduler/ })
  const allowed = 'Package {name:"limits", caps: [.Scheduler]}'
  writeFileSync(manifest, allowed)
  run(
    compile().binary,
    `
    await assert.rejects(addon.checked(42, false), { code: "ERR_BLOOD_RESULT", message: /BadWidth/ })
    assert.equal(await addon.checked(42, true), 42)
    await assert.rejects(addon.positive(Int32Array.of(1, -1)), { code: "ERR_BLOOD_TRAP" })
    assert.deepEqual(await addon.positive(Int32Array.of(1, 2)), Int32Array.of(1, 2))
  `,
  )
  assert.equal(readFileSync(manifest, "utf8"), allowed)
})
