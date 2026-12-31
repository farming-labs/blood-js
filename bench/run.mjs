import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { cpus, release } from "node:os"
import { join, resolve } from "node:path"
import { setImmediate as nextTurn } from "node:timers/promises"
import { parseArgs, stripVTControlCharacters } from "node:util"
import { build } from "@farming-labs/blood-js"
import { bufferAddons, bufferCases, checkSums, sumAddons, sumPairs } from "./sums.mjs"
import {
  checkIndependent,
  snapshotCases,
  copyCases,
  copyPairs,
  checkCopy,
  checkOwned,
  checkInplace,
  inplaceCases,
} from "./copy.mjs"
import { report, summarize } from "./stats.mjs"
import { nativeThreadClock, nodeThreadClock } from "./clock.mjs"
import { digest } from "../dist/artifacts.js"

const { values } = parseArgs({
  options: {
    baseline: { type: "string" },
    text: { type: "boolean" },
    sums: { type: "boolean" },
    buffers: { type: "boolean" },
    extended: { type: "boolean" },
    owned: { type: "boolean" },
    snapshot: { type: "boolean" },
    eager: { type: "boolean" },
    copy: { type: "boolean" },
    inplace: { type: "boolean" },
  },
})
const sliceCopy = values.snapshot || values.eager
if (values.extended && !values.buffers && !values.owned && !sliceCopy)
  throw new Error("Use --extended with --buffers, --owned, --snapshot or --eager.")
const copying = values.owned || values.copy || sliceCopy
const sumOnly = values.sums || values.buffers
if (
  [
    values.sums,
    values.buffers,
    values.owned,
    values.snapshot,
    values.eager,
    values.copy,
    values.inplace,
    values.text,
  ].filter(Boolean).length > 1
)
  throw new Error(
    "Select just one of --sums, --buffers, --owned, --snapshot, --eager, --copy, --inplace or --text.",
  )
if (values.owned && values.baseline) throw new Error("Run --owned separately from --baseline.")
if (values.eager && values.baseline) throw new Error("Run --eager separately from --baseline.")
if (values.snapshot && values.baseline)
  throw new Error("Run --snapshot separately from --baseline.")
if (values.inplace && values.baseline) throw new Error("Run --inplace separately from --baseline.")
if (sumOnly && values.baseline)
  throw new Error("Run --sums or --buffers separately. Each includes its own Blood baseline.")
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
const feature = sumOnly ? "sums" : copying ? "copy" : values.inplace ? "inplace" : ""
const env = { ...process.env, CARGO_TARGET_DIR: join(rust, "target") }
execFileSync(
  "cargo",
  ["build", "--release", "--locked", ...(feature ? ["--features", feature] : [])],
  { cwd: rust, env, stdio: "inherit" },
)
const ext = process.platform === "darwin" ? "dylib" : "so"
const reference = join(out, feature ? `reference-${feature}.node` : "reference.node")
copyFileSync(join(env.CARGO_TARGET_DIR, "release", "libaddon_reference." + ext), reference)
const profile = values.eager
  ? "eager"
  : values.snapshot
    ? "snapshot"
    : values.owned
      ? "owned"
      : values.buffers
        ? "buffers"
        : feature
const entry = join(
  root,
  values.owned || sliceCopy
    ? `../examples/${profile}.blood`
    : sumOnly || values.inplace
      ? `../examples/${feature}.blood`
      : values.copy
        ? "copy.blood"
        : "bindings.blood",
)
const current = build({
  entry,
  outDir: join(out, sliceCopy || values.owned ? profile : feature || "blood"),
  release: true,
})
if (values.baseline) {
  const dir = resolve(values.baseline, "..")
  const { bloodJs } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
  assert.equal(resolve(values.baseline), join(dir, bloodJs.binary))
  assert.equal(
    bloodJs.sourceHash,
    digest(readFileSync(entry)),
    "Rebuild the baseline using the same Blood source.",
  )
  assert.equal(
    bloodJs.sha256,
    digest(readFileSync(values.baseline)),
    "Rebuild the baseline to restore its binary.",
  )
}
const original =
  (values.inplace || values.owned || sliceCopy) &&
  build({
    entry: join(
      root,
      sliceCopy ? "../examples/owned.blood" : values.owned ? "copy.blood" : "inplace-before.blood",
    ),
    outDir: join(out, profile + "-before"),
    release: true,
  })
const slices =
  values.copy &&
  build({
    entry: join(root, "../examples/slices.blood"),
    outDir: join(out, "slices"),
    release: true,
  })
const addons = sumOnly
  ? (values.buffers ? bufferAddons : sumAddons)(require(reference), require(current.binary))
  : {
      rust: require(reference),
      ...(values.baseline && { before: require(resolve(values.baseline)) }),
      ...(original && { before: require(original.binary) }),
      blood: require(current.binary),
      ...(slices && { slice: require(slices.binary) }),
    }
const keys = Object.keys(addons)
const warmups = 8,
  rounds = 31,
  batches = values.extended ? 127 : 31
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
const sets =
  copying || values.inplace
    ? copyCases(values.eager ? [[33554445, 1]] : [])
    : values.buffers
      ? bufferCases()
      : [32, 4096, 1048576].map((n, i) => {
          const bytes = Uint8Array.from({ length: n + 4 }, (_, i) => i % 251).subarray(1, n + 1)
          return {
            name: "sum-" + n,
            count: [12000, 3000, 24][i],
            bytes,
            expected: BigInt(bytes.reduce((a, b) => a + b, 0)),
          }
        })
if (sumOnly) checkSums(addons)
if (values.owned) checkOwned(addons, sets)
if (sliceCopy) checkIndependent(addons, sets)
for (const api of Object.values(addons)) {
  if (values.inplace) {
    checkInplace(api, sets)
    continue
  }
  if (copying) {
    checkCopy(api, sets)
    continue
  }
  assert.equal(api.sum(new Uint8Array()), 0n)
  for (const { bytes, expected } of sets) assert.equal(api.sum(bytes), expected)
  if (sumOnly) continue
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
const standardCases = [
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
  ...sets.map(({ name, bytes, expected, count }) =>
    copying
      ? [
          name,
          count,
          "copy",
          (f, n) => {
            let total = 0
            for (let i = 0; i < n; i++) {
              const value = f(bytes)
              total += value.length + value[0] + value[value.length - 1]
            }
            return total
          },
          (n) => n * (bytes.length + bytes[0] + bytes[bytes.length - 1]),
        ]
      : [
          name,
          count,
          "sum",
          (f, n) => {
            let total = 0
            for (let i = 0; i < n; i++) total += Number(f(bytes))
            return total
          },
          (n) => n * Number(expected),
        ],
  ),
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
const cases = values.inplace
  ? inplaceCases(sets)
  : sliceCopy
    ? [...standardCases, ...snapshotCases(sets)]
    : standardCases
function version(command, args = ["--version"]) {
  return stripVTControlCharacters(execFileSync(command, args, { encoding: "utf8" })).split("\n")[0]
}
const lock = readFileSync(join(rust, "Cargo.lock"), "utf8")
const nativeClock = process.platform === "linux"
function processClock() {
  const { user, system } = process.cpuUsage()
  return (user + system) * 1000
}
const cpuNow = values.eager
  ? processClock
  : nativeClock
    ? nativeThreadClock(out)
    : process.threadCpuUsage && nodeThreadClock
const environment = {
  ...(cpuNow && {
    cpuClock: values.eager
      ? "process.cpuUsage"
      : nativeClock
        ? "CLOCK_THREAD_CPUTIME_ID"
        : "process.threadCpuUsage",
  }),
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
  bytes: copying
    ? sets.map(({ bytes }) => bytes.length)
    : greetings.map((input) => Buffer.byteLength(input)),
  ...(values.text && { profile: "text" }),
  ...(values.sums && { profile: "sums" }),
  ...((values.buffers || copying || values.inplace) && {
    profile,
    ...(original && { baselineBinary: digest(readFileSync(original.binary)) }),
    ...(values.baseline && { baselineBinary: digest(readFileSync(values.baseline)) }),
    rustBinary: digest(readFileSync(reference)),
    bloodBinary: digest(readFileSync(current.binary)),
    ...(slices && { sliceBinary: digest(readFileSync(slices.binary)) }),
  }),
}
const results = {}
for (const [name, count, method, run, expected] of cases) {
  if (values.text && method !== "greet") continue
  if (sumOnly && method !== "sum") continue
  if (copying && method !== "copy") continue
  const answer = expected(count)
  const sync = method !== "asyncAdd"
  const samples = Object.fromEntries(keys.map((key) => [key, []]))
  const cpu = sync && cpuNow ? Object.fromEntries(keys.map((key) => [key, []])) : null
  for (let i = -warmups; i < rounds * batches; i++) {
    const rotation = Math.floor((i + warmups) / 2) % keys.length
    const order = keys.slice(rotation).concat(keys.slice(0, rotation))
    if (i % 2) order.reverse()
    for (const key of i < 0 ? order : [...order, ...order.toReversed()]) {
      const fn = addons[key][key === "rust" && name === "poolAdd" ? "poolAdd" : method]
      const usage = cpu && cpuNow()
      const start = process.hrtime.bigint()
      const actual = sync ? run(fn, count) : await run(fn, count)
      const elapsed = Number(process.hrtime.bigint() - start) / count
      const cost = cpu && cpuNow() - usage
      assert.equal(actual, answer, name + " " + key)
      if (i >= 0) {
        samples[key].push(elapsed)
        if (cpu) cpu[key].push(cost / count)
      }
    }
    // Native finalizers can run between mirrored pairs without becoming part of either time.
    if (copying) await nextTurn()
  }
  function comparisons(data) {
    if (values.copy) return copyPairs(data)
    if (values.sums) return sumPairs(data)
    return { [name]: data }
  }
  const runs = comparisons(samples)
  const costs = cpu && comparisons(cpu)
  for (const [key, times] of Object.entries(runs)) {
    const id = values.sums || values.copy ? name.replace(method, key) : name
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
if (copying) environment.maxRssKiB = process.resourceUsage().maxRSS
const data = { environment, results }
const summary = report(data)
const filename = values.extended ? profile + "-extended" : (environment.profile ?? "results")
writeFileSync(join(out, filename + ".json"), JSON.stringify(data, null, 2) + "\n")
writeFileSync(join(out, filename + ".md"), summary)
console.log(summary)
