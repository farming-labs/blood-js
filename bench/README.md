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

- Report the median and nearest-rank p95 of **all** batch times divided by calls per batch. Measure elapsed time with `process.hrtime.bigint()`. For synchronous calls on Linux use [the calling thread’s CPU clock](https://man7.org/linux/man-pages/man3/clock_gettime.3.html) in a separate local addon. The first hosted run using Node’s resource usage counters produced a nonpositive CPU interval. Keep rejecting nonpositive timings. On macOS use `process.threadCpuUsage()` where available. The JSON report identifies the clock. Both readings surround the wall-time measurement.
- Within each round, take the median of the first positions and the median of the second positions for each implementation. Divide reference by Blood at matching positions. The median of these 62 ratios is the paired ratio. Above one favors Blood.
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

Run the example from the repository root with `node --import @farming-labs/blood-js/register`. The Rust `sums` feature adds a second function for the two byte sum profiles. That command writes `sums.json` and `sums.md` alongside the standard results. Repeated rows use identical samples when they share the same function at the same input size.

## Measure large Node buffers

The blocked Rust sum is the faster Rust control at 4 KiB and 1 MiB. Compare it with a Blood implementation that adds bytes in parallel, keeping the previous Blood block loop as the baseline. Use the same offset `Buffer` for all three native calls. Test 4 KiB, 1 MiB and three larger sizes with a 13-byte tail beyond 8, 16 and 32 MiB. Repeat the original 4 KiB and 1 MiB `Uint8Array` cases separately.

Check every tail up to two unrolled iterations, sentinel bytes outside each view, changed input and a result above 32 bits. Keep every timing. Report a win only when the paired difference exceeds the larger A/A p95 in that case. A result on a reused input describes that workload only.

Run `pnpm bench --buffers` for the standard 31 pairs per round. For a busy host, use `pnpm bench --buffers --extended` for 127 pairs per round. Keep the same controls, rounds and 8 warmup batches. A longer round makes the median less sensitive to a short scheduling interruption. Save the standard and extended runs separately. Never pool their samples. The output files are `buffers.json` and `buffers.md` for the standard run, and `buffers-extended.json` and `buffers-extended.md` for the longer run. Both JSON reports include the SHA-256 digest of each measured binary.

The [first](buffers-first.md), [second](buffers-second.md) and [third](buffers-third.md) standard runs all favored `sumBytes` over the Rust block loop at 4 KiB. At 1 MiB all three Node Buffer results were within the measured spread. The third run separated the two at 8 MiB + 13 bytes. In the [extended run](buffers-extended.md) on an Apple M1, the paired ratios were 1.424× at 4 KiB, 1.287× at 1 MiB and 1.143× at 8 MiB + 13. Neither implementation had a clear lead at 16 or 32 MiB + 13. A [second extended run](buffers-repeat.md) rebuilt both addons. It measured 1.525× at 4 KiB, 1.287× at 1 MiB and 1.135× at 8 MiB + 13. Again the two largest cases were within the spread. The machine was shared, with a virtual machine running during the repeat. Read the individual p95 values before using these numbers for a latency budget.

These measurements include the arithmetic. They cannot isolate the cost of crossing Node-API.

`sumBytes` reads 256 bytes per iteration using eight independent accumulators. The Blood function multiplies bytes by one and sums adjacent groups of four using `std.simd.u8x16.udot`. It reduces the lanes once per block and adds the remaining bytes. A block holds at most 8 MiB, so the maximum subtotal is 2,139,095,040. The outer sum is 64-bit. The builder leaves other functions unchanged.

```js
import { sumBytes } from "./examples/sums.blood"

const input = Buffer.alloc(20_000_000, 255)
console.log(sumBytes(input)) // 5100000000n
```

## Measure an independent buffer copy

Run `pnpm bench --copy`. The [Rust reference](reference/src/lib.rs) returns a new Buffer from `bytes.to_vec()`. The [Blood vector](copy.blood) makes an owned vector. The [Blood slice](../examples/slices.blood) borrows the input until the adapter copies the selected range into a new Buffer. The harness compares every byte before timing and checks that changing the output leaves the input intact. It gives Node a turn between mirrored pairs so that native finalizers can run. The reports are `copy.md` and `copy.json` under `.blood-js/bench`.

In the [copy run](copy.md), the 1 MiB vector median fell from 165.79 µs with the prior adapter to 117.36 µs. The Rust median was 74.94 µs. Rust had a clear lead over the owned vector at 1 MiB and 8 MiB + 13. The slice returned the same bytes in 70.94 µs at 1 MiB. All three slice comparisons with Rust fell within the measured spread. An earlier harness without the turn between pairs ran out of memory during repeated allocations. Its incomplete run is excluded from these comparisons.

To reproduce the prior adapter comparison, build the identical vector fixture from the earlier builder source.

```sh
mkdir -p .blood-js
previous=$(mktemp -d "$PWD/.blood-js/previous.XXXXXXXX")
git archive cffa319 -- src native tsconfig.json package.json | tar -x -C "$previous"
ln -s "$PWD/node_modules" "$previous/node_modules"
pnpm exec tsc -p "$previous/tsconfig.json"
node "$previous/dist/cli.js" build bench/copy.blood --release -o "$previous/out"
pnpm bench --copy --baseline "$previous"/out/copy.*.node
```

## Compare owned byte vectors

Run `pnpm bench --owned` or `pnpm bench --owned --extended`. The [external result](../examples/owned.blood) and [ordinary result](copy.blood) have the same Blood function body. Both allocate a fresh `Vec<u8>` with `bytes.to_vec()`. The external result keeps its allocation. The ordinary result copies into transferable Node storage. The [napi-rs function](reference/src/lib.rs) gives Node the bytes of a new Rust vector. All three calls receive the same one-byte-offset view. No caller supplies a destination.

Preflight checks the function bodies, byte contents, independent live results, visible byte range and backing store transfer flags. The timed calls consume the length and endpoints. The loop returns to the event loop after each mirrored pair so finalizers can run. The standard run records 1,922 batches per size and implementation. The extended run records 7,874. The files under `.blood-js/bench` use `owned` or `owned-extended` with `.md` and `.json` extensions.

The [first run](owned-first.md) and [repeat](owned.md) used identical binaries on a busy Apple M1. In the first run, switching to external storage reduced the 1 MiB median from 59.01 to 33.76 µs and the 8 MiB + 13 median from 1,040.40 to 502.98 µs. Both improvements exceeded the same-addon spread. The repeat had much higher variance. Both large medians improved again, but neither wall-time change exceeded the spread in that run. The 4 KiB median rose in both runs. Neither run established a lead over napi-rs at any size.

The [extended M1 run](owned-extended.md) measured 1.719× and 1.999× improvements over ordinary Blood at 1 MiB and 8 MiB + 13. Both comparisons with Rust stayed within the measured spread. The Mac was shared with other CPU work. A four-worker Blood prototype also had higher medians than Rust at both sizes in a short exploratory run. It is excluded from the single-threaded comparisons.

The two Linux x64 extended runs used Node 24 and an AMD EPYC 9V74. In the [first run](owned-linux-first.md) ([CI](https://github.com/farming-labs/blood-js/actions/runs/52907651739)), external returns were 1.934× faster than ordinary Blood returns at 1 MiB and 2.125× faster at 8 MiB + 13 by paired ratio. The [repeat](owned-linux.md) ([CI](https://github.com/farming-labs/blood-js/actions/runs/52907812901)) measured 1.832× and 2.099×. The Rust median was lower at both large sizes on both runs. The difference was within the same-addon spread. At 4 KiB, Rust and ordinary Blood were each faster than external Blood on both runs. Use the ordinary result for small copies and worker transfers.

On pushes to the default branch, the Linux x64 job runs the extended comparison on Node 24. Its summary records all outcomes, including inconclusive results. A wrong answer fails CI. Timing differences do not.

## Compare eager copies

Run `pnpm bench --eager` or `pnpm bench --eager --extended`. Each addon creates a new writable Buffer. The [eager slice](../examples/eager.blood) copies every byte before returning. The [owned vector](../examples/owned.blood) is the Blood baseline. Both use the same [Rust vector reference](reference/src/lib.rs) as the snapshot comparison. Preflight checks every byte, independent writes, two live results and matching transfer restrictions.

The inputs are one-byte-offset views of 4 KiB, 1 MiB, 8 MiB + 13 bytes and 32 MiB + 13 bytes. Copy consumes the size and endpoints. Read compares all bytes to the source. Overwrite calls `.fill(42)` on the entire new result. Each measurement includes the allocation and copy. The caller can still use or modify the original input.

The starting size for parallel copies is 8 MiB. Read wall time alongside process CPU time. The latter includes helpers, collection and other process activity. Save the Markdown report and JSON samples in `.blood-js/bench` before repeating a run. Smaller buffers, busy machines and single-core deployments can favor a single-threaded copy.

### Hosted results

The [README](../README.md#benchmarks) shows the fifth run on each host. The table below keeps all five revisions separate. Each link opens one job with its hardware, toolchain, median, p95, same-addon spread and CPU results. The Rust reference and timing code stayed the same. The fifth run includes a Linux fix for joining helper threads.

Each cell is the [paired ratio](#how-to-read-the-numbers) of napi-rs time to Blood time. Both sizes include an extra 13 bytes. Read and overwrite include the copy. A dagger (†) marks an inconclusive result.

| Job                                                                                           | 8 MiB copy |     Read | Overwrite | 32 MiB copy |     Read | Overwrite |
| --------------------------------------------------------------------------------------------- | ---------: | -------: | --------: | ----------: | -------: | --------: |
| [Linux 1](https://github.com/farming-labs/blood-js/actions/runs/52944366186/job/163918160809) |   1.388× † | 1.193× † |  1.166× † |      2.099× |   1.971× |    2.024× |
| [macOS 1](https://github.com/farming-labs/blood-js/actions/runs/52944366186/job/163918160619) |     1.571× | 1.103× † |    1.206× |      1.591× |   1.244× |    1.296× |
| [Linux 2](https://github.com/farming-labs/blood-js/actions/runs/52946296816/job/163924603980) |     1.728× |   1.221× |    1.209× |      2.008× |   1.727× |    1.763× |
| [macOS 2](https://github.com/farming-labs/blood-js/actions/runs/52946296816/job/163924604058) |     1.424× | 1.163× † |    1.261× |      1.523× |   1.285× |    1.399× |
| [Linux 3](https://github.com/farming-labs/blood-js/actions/runs/52946471513/job/163925185318) |   1.368× † | 1.165× † |  1.141× † |      1.999× |   1.968× |    2.013× |
| [macOS 3](https://github.com/farming-labs/blood-js/actions/runs/52946471513/job/163925184578) |     1.437× | 1.184× † |  1.214× † |      1.689× |   1.244× |    1.469× |
| [Linux 4](https://github.com/farming-labs/blood-js/actions/runs/52946778321/job/163926212649) |     1.672× | 1.114× † |  1.118× † |      2.079× | 1.493× † |  1.497× † |
| [macOS 4](https://github.com/farming-labs/blood-js/actions/runs/52946778321/job/163926212295) |     1.510× |   1.239× |    1.330× |      1.665× |   1.265× |    1.435× |
| [Linux 5](https://github.com/farming-labs/blood-js/actions/runs/52947343054/job/163928092244) |   1.026× † | 0.948× † |  0.968× † |      2.036× |   1.934× |    2.016× |
| [macOS 5](https://github.com/farming-labs/blood-js/actions/runs/52947343054/job/163928092324) |     1.338× | 1.165× † |    1.171× |      1.443× |   1.228× |  1.275× † |

At 32 MiB + 13 bytes, Blood finished sooner by more than the measured variation in 10 of 10 copy jobs, 9 of 10 reads and 8 of 10 overwrites. At 8 MiB + 13 bytes, the counts fell to 7, 2 and 5. All remaining comparisons in the table were inconclusive. In Linux run 5, for example, copying and overwriting 8 MiB + 13 bytes took 564 µs with Blood and 550 µs with napi-rs, with a 51.6% same-addon spread.

### First run

The [Linux x64 report](eager-linux.md) ([CI job](https://github.com/farming-labs/blood-js/actions/runs/52944366186/job/163918160809)) and [macOS arm64 report](eager-macos.md) ([CI job](https://github.com/farming-labs/blood-js/actions/runs/52944366186/job/163918160619)) use the standard run. Each case has eight warmups and 1,922 measured batches per addon. Both large sizes include 13 extra bytes. Times below are wall-clock median / p95 in milliseconds. Ratios use mirrored pairs, so they can differ from the ratio of the two medians.

| Host        | Size          | Operation          |         napi-rs |          Blood | Paired ratio | A/A p95 |
| ----------- | ------------- | ------------------ | --------------: | -------------: | -----------: | ------: |
| Linux x64   | 8 MiB + 13 B  | Copy               |   0.700 / 4.016 |  0.510 / 2.506 |       1.388× |  124.4% |
| Linux x64   | 8 MiB + 13 B  | Copy and overwrite |   1.118 / 4.594 |  0.953 / 2.770 |       1.166× |   19.5% |
| Linux x64   | 32 MiB + 13 B | Copy               | 18.325 / 19.667 | 8.842 / 11.939 |       2.099× |   27.8% |
| Linux x64   | 32 MiB + 13 B | Copy and overwrite | 19.720 / 20.932 | 9.697 / 12.648 |       2.024× |   11.0% |
| macOS arm64 | 8 MiB + 13 B  | Copy               |   1.039 / 2.278 |  0.683 / 1.896 |       1.571× |   21.6% |
| macOS arm64 | 8 MiB + 13 B  | Copy and overwrite |   0.931 / 1.685 |  0.786 / 1.408 |       1.206× |   15.5% |
| macOS arm64 | 32 MiB + 13 B | Copy               |   3.552 / 6.672 |  2.302 / 4.617 |       1.591× |   28.9% |
| macOS arm64 | 32 MiB + 13 B | Copy and overwrite |   4.063 / 7.333 |  3.198 / 5.210 |       1.296× |   18.9% |

At 32 MiB, the eager slice beat the Rust vector for copying, reading and overwriting on both hosts. At 8 MiB, only the Mac's copy and overwrite cleared the noise check. All three Linux comparisons at that size were inconclusive. The full reports include smaller inputs, the Blood vector baseline and process CPU.

Parallel copies can cost more CPU. For example, at 32 MiB the median process CPU for a copy and overwrite rose from 23.51 to 28.51 ms on Linux and from 4.24 to 7.07 ms on macOS. Measure your workload under load before enabling eager copies on multiple concurrent calls.

## Compare external slice snapshots

Run `pnpm bench --snapshot` or `pnpm bench --snapshot --extended`. All three implementations return a new writable Node Buffer from the same one-byte-offset input. The [Rust addon](reference/src/lib.rs) and [Blood vector](../examples/owned.blood) eagerly copy into a vector. The [Blood slice](../examples/snapshot.blood) returns a snapshot of the selected range. All three results have a zero offset, an exact-length backing store and the same transfer restrictions. Preflight checks every byte and verifies that changing the input or one of two live results leaves the other result intact.

Each measurement includes the addon call. The `copy` case reads the length and endpoints. The `read` case calls `result.equals(input)` on equal buffers to compare every byte. The `overwrite` case fills the entire result with 42 and consumes its length and endpoints. The input stays unchanged between timed calls. The loop yields after each mirrored pair so finalizers can run.

On macOS, snapshots of at least 2 MiB can use copy-on-write for complete pages. This can move work to a later access, including writes to the source. Use the vector when you plan to rewrite the whole buffer. Other platforms use an eager copy. Keep these results separate from `--owned`, which requires the same Blood function body on both sides.

The standard run records 1,922 batches per case and implementation. The extended run records 7,874. Both save a report and raw samples in `.blood-js/bench` under `snapshot` or `snapshot-extended`. On pushes, the Node 24 Linux x64 and macOS arm64 jobs run the standard comparison. Correctness is required. Timing differences never fail the build.

The [standard run](snapshot.md) and [extended run](snapshot-extended.md) used the same three binaries on a shared Apple M1. At 8 MiB + 13, returning the snapshot and reading the endpoints was 22.988× and 17.815× faster than the Rust vector by paired ratio. In the extended run the median was 28.54 µs for the snapshot, 490.29 µs for the Blood vector and 494.27 µs for Rust. The corresponding p95 times were 203.50 µs, 1,160.13 µs and 1,128.75 µs.

With a full read at that size, Rust led in the standard run and the extended run was inconclusive. With a full overwrite, Rust won both times. The extended median rose to 1,979.98 µs for the snapshot against 692.10 µs for Rust. At 4 KiB and 1 MiB, none of the wall-time differences between the snapshot and Rust exceeded the same-addon spread. These measurements cover calls on a reused input. They do not measure later writes to that input or garbage collection after the call.

## Reuse a destination buffer

Run `pnpm bench --inplace` to measure `copyInto` and `fill`. Both addons receive the same offset Node Buffer as the destination. The Rust reference uses a borrowed `BufferSlice`. Blood takes a mutable slice. Both versions of `copyInto` require a disjoint source and enough room to copy every byte. Each returns the byte count as a bigint. The harness verifies every byte, a short target and the untouched guard bytes before timing. It checks both ends of the destination after every call.

The [first run](inplace-first.md) used Blood's `std.slice.copy_from` and favored Rust at all three copy sizes. The [paired run](inplace.md) kept [that implementation](inplace-before.blood) and added the [direct loop](../examples/inplace.blood). At 1 MiB the old Blood median was 40.42 µs, the direct loop took 20.29 µs and Rust took 20.13 µs. The new loop improved on the old one by 1.951× in the paired comparison. At 8 MiB + 13 the spread was too large to attribute the difference in wall time. The direct loop and Rust were within the spread at all sizes. Both Blood addons used the same fill function as a control.

Reusing a destination requires different caller code from returning a fresh Buffer. Keep the two experiments separate. The JSON report includes the digest of each binary. All runs used a shared host. The in-place tests overlapped a virtual machine and other CPU work.
