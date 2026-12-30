import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { cpus, release } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs, stripVTControlCharacters } from "node:util"
import { build } from "blood-js"
import { checkSums, sumAddons, sumPairs } from "./sums.mjs"
import { report, summarize } from "./stats.mjs"
import { digest } from "../dist/artifacts.js"

const { values } = parseArgs({
  options: { baseline: { type: "string" }, text: { type: "boolean" }, sums: { type: "boolean" } },
})
if (values.sums && (values.baseline || values.text))
  throw new Error("Run --sums separately. It includes its own plain Blood loop as a baseline.")
const root = import.meta.dirname
const out = join(root, "../.blood-js/bench")
const rust = join(root, "reference")
const require = createRequire(import.meta.url)
mkdirSync(out, { recursive: true })
if (
  process.env.RUSTFLAGS ||
  process.env.CARGO_ENCODED_RUSTFLAGS ||
  (process.env.BLOOD_CPU && process.env.BLOOD_CPU !== "generic")
)
  throw new Error(
    "Unset RUSTFLAGS, CARGO_ENCODED_RUSTFLAGS and BLOOD_CPU to compare the generic release builds.",
  )
const env = { ...process.env, CARGO_TARGET_DIR: join(rust, "target") }
execFileSync(
  "cargo",
  ["build", "--release", "--locked", ...(values.sums ? ["--features", "sums"] : [])],
  { cwd: rust, env, stdio: "inherit" },
)
const ext = process.platform === "darwin" ? "dylib" : "so"
const reference = join(out, values.sums ? "reference-sums.node" : "reference.node")
copyFileSync(join(env.CARGO_TARGET_DIR, "release", "libaddon_reference." + ext), reference)
const current = build({
  entry: join(root, values.sums ? "../examples/sums.blood" : "bindings.blood"),
  outDir: join(out, values.sums ? "sums" : "blood"),
  release: true,
})
if (values.baseline) {
  const dir = resolve(values.baseline, "..")
  const { bloodJs } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
  assert.equal(resolve(values.baseline), join(dir, bloodJs.binary))
  assert.equal(
    bloodJs.sourceHash,
    digest(readFileSync(join(root, "bindings.blood"))),
    "Rebuild the baseline using the same Blood source.",
  )
  assert.equal(
    bloodJs.sha256,
    digest(readFileSync(values.baseline)),
    "Rebuild the baseline to restore its binary.",
  )
}
const addons = values.sums
  ? sumAddons(require(reference), require(current.binary))
  : {
      rust: require(reference),
      ...(values.baseline && { before: require(resolve(values.baseline)) }),
      blood: require(current.binary),
    }
const keys = Object.keys(addons)
const warmups = 8,
  rounds = 31,
  batches = 31
const text = "ሰላም\0海"
const profiles = values.text
  ? [
      ["ascii", "x".repeat(3328), 100],
      ["one-accent", "é" + "x".repeat(3326), 100],
      ["latin1", "é".repeat(1664), 100],
      ["mixed", text.repeat(256), 100],
      ["ascii-prefix", "x".repeat(1024) + "海".repeat(768), 100],
      ["supplementary", "𝄞".repeat(832), 100],
    ]
  : [text, text.repeat(256)].map((input, i) => [
      "greet-" + Buffer.byteLength(input),
      input,
      [3000, 100][i],
    ])
const greetings = profiles.map(([, input]) => input)
if (values.text) for (const input of greetings) assert.equal(Buffer.byteLength(input), 3328)
const sets = [32, 4096, 1048576].map((n) => {
  const bytes = Uint8Array.from({ length: n + 4 }, (_, i) => i % 251).subarray(1, n + 1)
  return { bytes, expected: BigInt(bytes.reduce((a, b) => a + b, 0)) }
})
if (values.sums) checkSums(addons)
for (const api of Object.values(addons)) {
  assert.equal(api.sum(new Uint8Array()), 0n)
  for (const { bytes, expected } of sets) assert.equal(api.sum(bytes), expected)
  if (values.sums) continue
  for (const [a, b] of [
    [20, 22],
    [-65536, 1],
    [0, 0],
    [1234, -1234],
  ]) {
    assert.equal(api.add(a, b), a + b)
    assert.equal(api.scale(a, b), a * b)
    assert.equal(await api.asyncAdd(a, b), a + b)
    if (api === addons.rust) assert.equal(await api.poolAdd(a, b), a + b)
  }
  for (const s of [...greetings, "", "world"]) assert.equal(api.greet(s), "Hello, " + s + "!")
}
const cases = [
  [
    "add",
    12000,
    "add",
    (f, n) => {
      let total = 0
      for (let i = 0; i < n; i++) total += f(i, 2)
      return total
    },
    (n) => (n * (n - 1)) / 2 + 2 * n,
  ],
  [
    "scale",
    12000,
    "scale",
    (f, n) => {
      let total = 0
      for (let i = 0; i < n; i++) total += f(i, 1.25)
      return total
    },
    (n) => (1.25 * n * (n - 1)) / 2,
  ],
  ...profiles.map(([name, input, count]) => [
    name,
    count,
    "greet",
    (f, n) => {
      let total = 0
      for (let i = 0; i < n; i++) total += f(input).length
      return total
    },
    (n) => n * ("Hello, " + input + "!").length,
  ]),
  ...sets.map(({ bytes, expected }, i) => [
    "sum-" + bytes.length,
    [12000, 3000, 24][i],
    "sum",
    (f, n) => {
      let total = 0
      for (let i = 0; i < n; i++) total += Number(f(bytes))
      return total
    },
    (n) => n * Number(expected),
  ]),
  ...["asyncAdd", "poolAdd"].map((name) => [
    name,
    70,
    "asyncAdd",
    async (f, n) => {
      let total = 0
      for (let i = 0; i < n; i++) total += await f(i, 2)
      return total
    },
    (n) => (n * (n - 1)) / 2 + 2 * n,
  ]),
]
function version(command, args = ["--version"]) {
  return stripVTControlCharacters(execFileSync(command, args, { encoding: "utf8" })).split("\n")[0]
}
const lock = readFileSync(join(rust, "Cargo.lock"), "utf8")
const environment = {
  cpu: cpus()[0].model,
  os: process.platform,
  release: release(),
  arch: process.arch,
  node: process.version,
  blood: version(process.env.BLOOD_BIN ?? "blood"),
  cc: version(process.env.CC ?? "cc"),
  rust: version("rustc"),
  napi: lock.match(/name = "napi"\nversion = "([^"]+)"/)[1],
  warmups,
  rounds,
  batches,
  repeats: 2,
  bytes: greetings.map((input) => Buffer.byteLength(input)),
  ...(values.text && { profile: "text" }),
  ...(values.sums && { profile: "sums" }),
}
const results = {}
for (const [name, count, method, run, expected] of cases) {
  if (values.text && method !== "greet") continue
  if (values.sums && method !== "sum") continue
  const answer = expected(count)
  const sync = method !== "asyncAdd"
  const samples = Object.fromEntries(keys.map((key) => [key, []]))
  const cpu =
    sync && process.threadCpuUsage ? Object.fromEntries(keys.map((key) => [key, []])) : null
  for (let i = -warmups; i < rounds * batches; i++) {
    const rotation = Math.floor((i + warmups) / 2) % keys.length
    const order = keys.slice(rotation).concat(keys.slice(0, rotation))
    if (i % 2) order.reverse()
    for (const key of i < 0 ? order : [...order, ...order.toReversed()]) {
      const fn = addons[key][key === "rust" && name === "poolAdd" ? "poolAdd" : method]
      const usage = cpu && process.threadCpuUsage()
      const start = process.hrtime.bigint()
      const actual = sync ? run(fn, count) : await run(fn, count)
      const elapsed = Number(process.hrtime.bigint() - start) / count
      const cost = cpu && process.threadCpuUsage(usage)
      assert.equal(actual, answer, name + " " + key)
      if (i >= 0) {
        samples[key].push(elapsed)
        if (cpu) cpu[key].push(((cost.user + cost.system) * 1000) / count)
      }
    }
  }
  const runs = values.sums ? sumPairs(samples) : { [name]: samples }
  const costs = cpu && (values.sums ? sumPairs(cpu) : { [name]: cpu })
  for (const [key, times] of Object.entries(runs)) {
    const id = values.sums ? name.replace("sum", key) : name
    const wall = summarize(times, environment)
    results[id] = {
      count,
      wall,
      samples: times,
      ...(costs && { cpu: summarize(costs[key], environment), cpuSamples: costs[key] }),
    }
    console.error(
      id,
      Object.fromEntries(Object.keys(times).map((k) => [k, Number(wall[k].medianNs.toFixed(2))])),
    )
  }
}
const data = { environment, results }
const summary = report(data)
const filename = environment.profile ?? "results"
writeFileSync(join(out, filename + ".json"), JSON.stringify(data, null, 2) + "\n")
writeFileSync(join(out, filename + ".md"), summary)
console.log(summary)
