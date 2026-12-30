# Compare native Node addons

**Run the same JavaScript calls against two release-built `.node` files.** The [Blood fixture](bindings.blood) uses this builder. The [Rust fixture](reference/src/lib.rs) uses [napi-rs](https://github.com/napi-rs/napi-rs) with Node-API 8. The Rust crate is private and stays out of the builder tarball.

## Measurements

Two independent runs used the same three compiled addons on an Apple M1. Both ran on a shared machine. The [first run](loaded-host.md) coincided with heavy host activity. The [repeat](results.md) ran without other builds or guest tests from this project. No measurements were combined.

In the repeat, Blood finished the double multiplication and 32-byte sum faster than napi-rs by the repeatability rule below. The long greeting was slower. The other six wall-time comparisons were too unstable to attribute. The calling-thread CPU results are separate. They favor Blood on addition, multiplication, short text and the 32-byte sum. Both runs favor Rust on long text. The earlier adapter and the current one ran the same Blood source.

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

Keep the three-way comparison in one run. Remove the temporary builder and the generated baseline when finished.

## What is measured

- `add` passes two signed 32-bit integers and returns a number. Inputs stay within range. `scale` multiplies two finite doubles. Blood retains its usual input checks.
- `greet` interpolates a mixed UTF-8 string with an embedded NUL. The long case repeats the same text 256 times. Blood can read up to 123 bytes of a plain synchronous string argument into local storage. Longer inputs pay for a bounded read and the exact-size conversion.
- `sum` receives a `Uint8Array` with a nonzero byte offset. Both addons borrow the selected slice, accumulate in a 64-bit integer and return a JS `bigint`. Lengths are in bytes. The prior Blood adapter copies the view before summing. The large case includes the actual loop and memory bandwidth.
- `asyncAdd` compares Blood's Node worker pool against a Rust async function on Tokio. `poolAdd` runs the identical Blood function again against a Rust `AsyncTask` on Node's worker pool. One outstanding call measures time to settle, including scheduling. It says nothing about saturated throughput.

Every addon must first pass the same expected results for arithmetic, negative numbers, Unicode, empty inputs, offset slices and resolved Promises. Every timed batch checks its accumulated result. Both implementations receive the same values through the same JS loop. The interval excludes compilation, startup, loading and input construction.

## How to read the numbers

Warm each case for eight batches per addon. Then run 31 rounds of 31 mirrored pairs per addon. Rotate which implementation starts and reverse the order. For example, a two-way pair can run A, B, B, A. The first and second appearances of A are the same-addon control, as are the two B calls.

- Report the median and nearest-rank p95 of **all** batch times divided by calls per batch. Measure elapsed time with `process.hrtime.bigint()`. Where available, also report `process.threadCpuUsage()` for synchronous cases.
- Within each round, take the median of the 31 first positions and the median of the 31 second positions for each implementation. Divide reference by Blood at matching positions. The median of these 62 ratios is the paired ratio. Above one favors Blood.
- For A/A, divide each round's larger same-addon median by the smaller and subtract one. Use the larger p95 spread of the two implementations. If the ratio's distance from parity, measured the same way, falls inside that spread, report **too unstable to attribute**. This repeatability check does not estimate a statistical confidence interval.

No samples were discarded. Keep slow results and unstable cases in the report. Performance numbers inform decisions and never gate CI. A result describes the measured task, machine and runtime only.
