# Compare native Node addons

**Run the same JavaScript calls against two release-built `.node` files.** The [Blood fixture](bindings.blood) uses this builder. The [Rust fixture](reference/src/lib.rs) uses [napi-rs](https://github.com/napi-rs/napi-rs) with Node-API 8. The Rust crate is private and stays out of the builder tarball.

## Measurements

The [first run](first.md) and [repeat](results.md) used the same three release binaries on a shared Apple M1. Both runs found Blood faster on the 32-byte sum and the Promise compared with Tokio. Both favored Rust on the 1 MiB sum. With both implementations using the Node worker pool, the difference stayed inside the same-addon noise in both runs.

The first run had five wall-time wins for Blood, one for Rust and three inconclusive cases. The repeat had two for each and five inconclusive cases. The long greeting used less calling-thread CPU with Blood in both runs. Its wall-time comparison was too noisy to call. The [text controls](text.md) compare six equally sized inputs. Rust was faster with one accented character. Blood was faster with Latin-1, mixed scripts and supplementary characters.

The [earlier loaded run](loaded-host.md) and [earlier repeat](before-text.md) predate the UTF-16 result conversion. Rust was faster on the long greeting in both. Keep these runs separate. Each report measures one machine and set of binaries, and includes every batch.

## Reproduce

Use the [native build tools](../docs/deployment.md), Node 24, pnpm and a Rust toolchain compatible with [Cargo.toml](reference/Cargo.toml) on the same machine. Keep both compilers on their default generic CPU settings. Leave `RUSTFLAGS`, `CARGO_ENCODED_RUSTFLAGS` and `BLOOD_CPU` unset. Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm bench
```

The first run downloads dependencies from the locked Cargo graph. The script builds both release addons, loads the binaries directly, checks their answers, then measures them in one Node process. It writes the summary to `.blood-js/bench/results.md` and every sample to `.blood-js/bench/results.json`. A subsequent run replaces these files. Keep a separate copy of each run you want to compare.

### Include the previous adapter

The optional `--baseline` takes a trusted, previously built raw addon next to its original package manifest. The harness checks the input digest and binary checksum before loading it. To compare the adapter before direct slice reads and short-string conversion, build the same fixture with the earlier builder. The following extracts only its source into a temporary directory and reuses the current development dependencies.

```sh
mkdir -p .blood-js
previous=$(mktemp -d "$PWD/.blood-js/previous.XXXXXXXX")
git archive 68d9f58 -- src native tsconfig.json package.json | tar -x -C "$previous"
ln -s "$PWD/node_modules" "$previous/node_modules"
pnpm exec tsc -p "$previous/tsconfig.json"
node "$previous/dist/cli.js" build bench/bindings.blood --release -o .blood-js/before
pnpm bench --baseline .blood-js/before/benchmark.*.node
```

Keep the three-way comparison in one run. To reproduce the separate text comparison, use the same commands with `92ad949` in place of `68d9f58`, a fresh output directory and `pnpm bench --text --baseline .blood-js/before/benchmark.*.node`. Remove the temporary builder and the generated baseline when finished.

The text check writes `text.json` and `text.md` alongside the standard results. It fixes the input at 3,328 UTF-8 bytes and measures 100 calls per batch. Cases cover ASCII, one accent followed by ASCII, repeated Latin-1, the original mixed greeting, 1,024 ASCII bytes followed by CJK text, and repeated supplementary characters. The baseline for this check already includes direct slice reads and short input buffers. The standard nine workloads still use the earlier baseline.

## What is measured

- `add` passes two signed 32-bit integers and returns a number. Inputs stay within range. `scale` multiplies two finite doubles. Blood retains its usual input checks.
- `greet` interpolates a mixed UTF-8 string with an embedded NUL. The long case repeats the same text 256 times. Blood can read up to 123 bytes of a plain synchronous string argument into local storage. Longer inputs pay for a bounded read and the exact-size conversion. For results from 256 through 65,536 bytes, the adapter checks for ASCII and otherwise converts valid UTF-8 into temporary UTF-16 storage before calling Node. Larger results use Node’s UTF-8 decoder.
- `sum` receives a `Uint8Array` with a nonzero byte offset. Both addons borrow the selected slice, accumulate in a 64-bit integer and return a JS `bigint`. Lengths are in bytes. The prior Blood adapter copies the view before summing. The large case includes the actual loop and memory bandwidth.
- `asyncAdd` compares Blood's Node worker pool against a Rust async function on Tokio. `poolAdd` runs the identical Blood function again against a Rust `AsyncTask` on Node's worker pool. One outstanding call measures time to settle, including scheduling. It says nothing about saturated throughput.

Every addon must first pass the same expected results for arithmetic, negative numbers, Unicode, empty inputs, offset slices and resolved Promises. Every timed batch checks its accumulated result. Both implementations receive the same values through the same JS loop. The interval excludes compilation, startup, loading and input construction.

## How to read the numbers

Warm each case for eight batches per addon. Then run 31 rounds of 31 mirrored pairs per addon. Rotate which implementation starts and reverse the order. For example, a two-way pair can run A, B, B, A. The first and second appearances of A are the same-addon control, as are the two B calls.

- Report the median and nearest-rank p95 of **all** batch times divided by calls per batch. Measure elapsed time with `process.hrtime.bigint()`. Where available, also report `process.threadCpuUsage()` for synchronous cases.
- Within each round, take the median of the 31 first positions and the median of the 31 second positions for each implementation. Divide reference by Blood at matching positions. The median of these 62 ratios is the paired ratio. Above one favors Blood.
- For A/A, divide each round's larger same-addon median by the smaller and subtract one. Use the larger p95 spread of the two implementations. If the ratio's distance from parity, measured the same way, falls inside that spread, report **too unstable to attribute**. This repeatability check does not estimate a statistical confidence interval.

No samples were discarded. Keep slow results and unstable cases in the report. Performance numbers inform decisions and never gate CI. A result describes the measured task, machine and runtime only.

## Separate loop cost from addon cost

The original 1 MiB byte sum was slower in Blood. Keep that comparison intact. To check how much the arithmetic matters, run `pnpm bench --sums`. This separate experiment keeps the borrowed offset view, `bigint` result, generic CPU and mirrored sampling schedule. It adds an 8 MiB block accumulator in each language and a Blood vector implementation. No library code rewrites the caller's loop.

Check the outputs at block boundaries, at vector tails and beyond the largest all-255 sum that fits in 32 bits. Keep every batch. Report the comparisons against both the original Rust loop and the same block algorithm, including inconclusive or slower results.

In the [measured comparison](sums.md), the [Blood block sum](../examples/sums.blood) beat the original Rust loop at all three sizes. Matching the algorithm on both sides changed the outcome. Blood was faster at 32 bytes. Rust was faster at 4 KiB and 1 MiB. At 1 MiB the batch medians were 89.88 µs for plain Blood, 48.91 µs for blocked Blood, 68.67 µs for plain Rust and 17.28 µs for blocked Rust. The explicit vector version showed no clear wall-time win over the ordinary Rust loop at either larger size.

Each block contains at most 8,388,608 bytes. Its maximum sum is 2,139,095,040, which fits in a signed 32-bit integer. The private Blood helper checks this bound before using wrapping addition. Both block implementations widen the subtotal to 64 bits for the final sum. The vector implementation multiplies groups of bytes by ones and handles the remaining bytes separately.

```js
import { blocked, dot, sum } from "./examples/sums.blood"

const bytes = Uint8Array.of(0, 20, 22, 0).subarray(1, 3)
console.log(sum(bytes), blocked(bytes), dot(bytes)) // 42n 42n 42n
```

Run the example from the repository root with `node --import blood-js/register`. The Rust `sums` feature adds a second function only for `pnpm bench --sums`. That command writes `sums.json` and `sums.md` alongside the standard results. Repeated rows use identical samples when they share the same function at the same input size.
