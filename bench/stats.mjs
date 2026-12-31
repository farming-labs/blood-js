import assert from "node:assert/strict"

function quantile(values, p) {
  const sorted = values.toSorted((a, b) => a - b)
  if (p === 0.5 && sorted.length % 2 === 0)
    return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
  return sorted[Math.ceil(values.length * p) - 1]
}

export function summarize(samples, { rounds, batches }) {
  const medians = {}
  for (const [key, values] of Object.entries(samples)) {
    assert.equal(values.length, rounds * batches * 2)
    assert.ok(
      values.every((n) => Number.isFinite(n) && n > 0),
      "Check the clock resolution or increase the number of calls.",
    )
    // Each forward pass is followed immediately by its mirror.
    medians[key] = []
    for (let start = 0; start < values.length; start += batches * 2) {
      for (const offset of [0, 1]) {
        const pass = Array.from({ length: batches }, (_, j) => values[start + 2 * j + offset])
        medians[key].push(quantile(pass, 0.5))
      }
    }
  }
  const result = {}
  for (const [key, times] of Object.entries(medians)) {
    const ratios = times.map((value, i) => medians.rust[i] / value)
    const aa = times
      .filter((_, i) => i % 2 === 0)
      .map((a, i) => Math.max(a / times[i * 2 + 1], times[i * 2 + 1] / a) - 1)
    result[key] = {
      medianNs: quantile(samples[key], 0.5),
      p95Ns: quantile(samples[key], 0.95),
      ratio: quantile(ratios, 0.5),
      noiseP95: quantile(aa, 0.95),
    }
    if (key === "blood" && medians.before)
      result[key].beforeRatio = quantile(
        times.map((value, i) => medians.before[i] / value),
        0.5,
      )
  }
  return result
}

export function verdict(stats, against = "rust") {
  const ratio = against === "before" ? stats.blood.beforeRatio : stats.blood.ratio
  const noise = Math.max(stats[against].noiseP95, stats.blood.noiseP95)
  if (Math.max(ratio, 1 / ratio) - 1 <= noise) return "too unstable to attribute"
  return ratio > 1 ? "Blood faster" : "Blood slower"
}

function ns(n) {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 })
}

function metricTable(results, metric, profile) {
  const data = Object.entries(results).filter(([, r]) => r[metric])
  if (!data.length) return ""
  const baseline = !!data[0][1][metric].before
  const pair = (t) => ns(t.medianNs) + " / " + ns(t.p95Ns)
  const pct = (x) => (100 * x).toFixed(1) + "%"
  const rows = [
    "| Work | Calls per batch | napi-rs | Blood | Ratio | A/A p95 | Outcome |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
  ]
  for (const [name, r] of data) {
    const s = r[metric]
    rows.push(
      `| ${name} | ${ns(r.count)} | ${pair(s.rust)} | ${pair(s.blood)} | ${s.blood.ratio.toFixed(3)}× | ${pct(Math.max(s.rust.noiseP95, s.blood.noiseP95))} | ${verdict(s)} |`,
    )
  }
  if (baseline) {
    rows.push(
      "",
      profile === "owned"
        ? "### Transferable and external Blood vectors"
        : profile === "eager"
          ? "### Blood external vector and eager external slice"
          : profile === "snapshot"
            ? "### Blood external vector and external slice snapshot"
            : profile === "inplace"
              ? "### Blood slice helper and direct loop"
              : profile === "buffers"
                ? "### Blood block loop and sumBytes"
                : profile === "sums"
                  ? "### Plain Blood loop and optimized Blood loop"
                  : "### Blood before and after the adapter changes",
      "",
      "| Work | Before | After | Ratio | A/A p95 | Outcome |",
      "| --- | ---: | ---: | ---: | ---: | --- |",
    )
    for (const [name, r] of data) {
      const s = r[metric]
      rows.push(
        `| ${name} | ${pair(s.before)} | ${pair(s.blood)} | ${s.blood.beforeRatio.toFixed(3)}× | ${pct(Math.max(s.before.noiseP95, s.blood.noiseP95))} | ${verdict(s, "before")} |`,
      )
    }
  }
  return rows.join("\n")
}

export function report({ environment: e, results }) {
  const thread = metricTable(results, "cpu", e.profile)
  const workloads =
    e.profile === "inplace"
      ? (e.baselineBinary
          ? "Before uses std.slice.copy_from. The new loop copies one element per source index. Both versions use the same fill loop as a control. "
          : "") +
        "Both addons reuse the same offset destination Buffer. copyInto copies a disjoint source, returns a bigint and leaves both guard ranges intact. fill writes a byte value over the visible range. The controls check every byte before timing. Each timed call consumes both endpoints. No destination is allocated in the timed loop."
      : e.profile === "owned"
        ? "Both addons copy a one-byte-offset Buffer into a new owned byte vector and give its storage to Node. Before uses the same Blood function with the ordinary transferable Buffer result. Preflight compares the Blood bodies, every byte, independent live outputs and transfer flags. Timed calls consume the length and both endpoints. The loop yields after each mirrored pair for native finalizers."
        : e.profile === "snapshot" || e.profile === "eager"
          ? "Each call returns a new independent external Buffer for the same one-byte-offset input. Rust and Before use eager vectors. " +
            (e.profile === "eager"
              ? "Blood copies every byte before returning. Copies of at least 8 MiB can use up to three threads."
              : "Blood returns a slice snapshot that can defer page copies on macOS.") +
            " Preflight checks every byte, writes to both sides, two live results and transfer flags. Copy reads the length and endpoints. Read compares every byte with the source. Overwrite fills the entire result and consumes its length and endpoints. Each row includes the call. The loop yields after each mirrored pair for native finalizers."
          : e.profile === "copy"
            ? "Each addon copies an offset Buffer into a new Node Buffer. Vector returns an owned Blood vector. Slice selects the same bytes in Blood without an intermediate vector. Both rows reuse the same Rust samples. Before, when present, is the earlier adapter returning an owned vector. Each call consumes the length and first and last bytes. The harness checks every byte and independent storage before timing. It yields to the event loop after each mirrored pair for native finalizers."
            : e.profile === "buffers"
              ? "All three functions read the same one-byte-offset view and return a bigint. The comparison uses Rust’s blocked sum and Blood’s sumBytes. Before is Blood’s blocked sum. Each length is in bytes. Each batch reuses its input."
              : e.profile === "sums"
                ? "All five implementations sum offset views. Blocks compares the Blood block sum with the ordinary Rust loop. Matched uses 8 MiB blocks on both sides. Vector compares the Blood dot product with the ordinary Rust loop. Rows with the same function and size reuse its measurements. Before is the plain Blood loop."
                : e.profile === "text"
                  ? `Each input has ${e.bytes[0]} UTF-8 bytes. Only the character mix changes.`
                  : `The greetings use ${e.bytes.join(" and ")} bytes of UTF-8. The sums read offset byte views of the indicated lengths. Async calls are awaited one at a time. The Rust asyncAdd uses Tokio and poolAdd uses Node’s worker pool. Blood uses its same worker-pool export in both cases.`
  const cpuDescription =
    e.cpuClock === "process.cpuUsage"
      ? "## Process CPU time\n\nIncludes helper threads and concurrent activity such as garbage collection. CPU time can exceed wall time."
      : "## Calling thread CPU time\n\nThis diagnostic excludes time waiting to run. It covers synchronous calls only."
  return `# Native Node addon measurements

${e.cpu}, ${e.os} ${e.release} ${e.arch}, Node ${e.node}. ${e.blood}, ${e.cc}, ${e.rust}, napi-rs ${e.napi}. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across ${e.rounds * e.batches * 2} batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for ${e.warmups} batches per addon before ${e.rounds} rounds of ${e.batches} forward and reverse pairs. ${workloads} No samples were discarded.

## Wall time

${metricTable(results, "wall", e.profile)}
${thread ? "\n" + cpuDescription + "\n\n" + thread + "\n" : ""}`
}
