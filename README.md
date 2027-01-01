# blood-js

**Compile [Blood](https://github.com/anomalyco/blood) functions into native Node.js addons with TypeScript declarations.**

> [!WARNING]
> The API and generated package format may change before 1.0.

Import a `.blood` file during development. Ship a `.node` binary with ESM and CommonJS entry points. Your app runs the compiled code without the Blood toolchain or a JavaScript fallback.

## Install

Use Apple silicon or Linux with glibc on x64 or arm64. Install Node.js with headers (22.15+ on the 22.x line or 23.5+), Blood 0.0.27 and Clang 16+. See [toolchain setup](https://github.com/farming-labs/blood-js/blob/main/docs/deployment.md#set-up-the-builder).

In a Node.js project, install [@farming-labs/blood-js](https://www.npmjs.com/package/@farming-labs/blood-js), build a native addon and test that `add(20, 22)` returns `42`.

```sh
npm install -D @farming-labs/blood-js
npx blood-js new math
npx blood-js build math/src/lib.blood --release -o math/dist
node --test math/test.mjs
```

The CLI is `blood-js`. If you installed the original GitHub tarball, see the [migration steps](https://github.com/farming-labs/blood-js/blob/main/docs/deployment.md#switch-from-the-github-tarball).

## Import Blood from JavaScript

Save these two files next to your `package.json`.

```blood
// math.blood
namespace math

pub fn add(a: i32, b: i32) -> i32 { a + b }
```

```js
// app.mjs
import { add } from "./math.blood"

console.log(add(20, 22)) // 42
```

Run `node --import @farming-labs/blood-js/register app.mjs`. The first import compiles the addon locally. Restart Node after editing the source. Only compile code you trust. A native addon runs with your process's privileges.

## Build for production

For the `add` example, run `npx blood-js build math.blood --release -o dist/math` and import `add` from `./dist/math/index.js`.

## Try it from source

Build the CLI and check the host toolchain with a real native call.

```sh
git clone https://github.com/farming-labs/blood-js.git
cd blood-js
pnpm install --frozen-lockfile
pnpm build
node dist/cli.js doctor
```

If `doctor` prints `add(20, 22) = 42`, Node loaded and ran the sample addon. Try the [standalone starter](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#start-a-project) with `node dist/cli.js new math`. Inside `math`, run `npm install`, `npm run dev` and `npm test`.

From source, try [async class methods](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#run-class-methods-on-a-worker), [functions that take and return instances](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#keep-state-in-blood), [iterable classes](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#loop-over-an-instance), [JavaScript dates](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#pass-a-date), [maps and sets](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#pass-a-map-or-a-set), [options with defaults](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#leave-out-a-value-that-has-a-default), [errors with their own codes](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#give-each-failure-a-code), [renamed types and fields](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#rename-a-type-a-field-or-a-variant), [camelCase names](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#use-camelcase-for-a-whole-file), [exported constants](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#export-a-constant) and [runtime enums](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#use-an-enum-at-runtime). These examples use bindings added since the last npm release.

For an [asynchronous export](https://github.com/farming-labs/blood-js/blob/main/examples/math.blood), run these commands from the repository root.

```sh
node --import @farming-labs/blood-js/register examples/direct.mjs
node dist/cli.js build examples/math.blood --release --async sum -o .blood-js/math
node examples/release.mjs
```

```js
import { add, sum } from "./.blood-js/math/index.js"

console.log(add(20, 22)) // 42
console.log(await sum(Uint8Array.of(1, 2, 3))) // 6n
```

Calls run synchronously by default. `--async sum` runs `sum` on Node's worker pool and returns a Promise. Blood's `u64` maps to a JavaScript `bigint`.

Ship the whole output directory for the target OS, CPU and system libraries. Check [cross-compilation and packaging](https://github.com/farming-labs/blood-js/blob/main/docs/deployment.md) and [CI results](https://github.com/farming-labs/blood-js/actions/workflows/ci.yml) before choosing a target. Windows and Android builds are experimental.

## Work with buffers

| If you need to…                | Use                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Read a Buffer or Uint8Array    | [A borrowed `[u8]` input](https://github.com/farming-labs/blood-js/blob/main/examples/sums.blood)        |
| Edit the caller's storage      | [A synchronous mutable slice](https://github.com/farming-labs/blood-js/blob/main/examples/inplace.blood) |
| Copy every byte before writing | [An eager external slice](https://github.com/farming-labs/blood-js/blob/main/examples/eager.blood)       |
| Return an owned vector         | [An external vector](https://github.com/farming-labs/blood-js/blob/main/examples/owned.blood)            |
| Select a range for reading     | [An external slice](https://github.com/farming-labs/blood-js/blob/main/examples/snapshot.blood)          |

External results keep their own storage. Use a [plain slice result](https://github.com/farming-labs/blood-js/blob/main/examples/slices.blood) when you need to transfer the buffer to another worker.

## Benchmarks

Both addons allocate a fresh, writable Node.js Buffer and copy **32 MiB + 13 bytes** before returning. The read compares every byte with the input. The overwrite fills the whole copy with `42`.

Wall time per call in **milliseconds, median / p95**. Lower is faster.

| Host        | Work             |       blood-js |         napi-rs | Paired ratio |
| ----------- | ---------------- | -------------: | --------------: | -----------: |
| Linux x64   | Copy             | 7.643 / 10.049 | 15.546 / 16.712 |       2.036× |
| Linux x64   | Copy + read      | 8.828 / 10.920 | 17.143 / 18.123 |       1.934× |
| Linux x64   | Copy + overwrite | 8.268 / 10.070 | 16.716 / 17.769 |       2.016× |
| macOS arm64 | Copy             |  2.557 / 4.709 |   3.591 / 6.936 |       1.443× |
| macOS arm64 | Copy + read      |  3.831 / 5.810 |   4.669 / 7.058 |       1.228× |
| macOS arm64 | Copy + overwrite |  3.285 / 5.533 |   4.174 / 7.376 | Inconclusive |

The ratio compares napi-rs time with Blood time in paired runs. The macOS overwrite difference fell within the variation between repeats. Faster copies can cost more CPU. On Linux, copy and overwrite used **24.00 ms** of median process CPU time with Blood and **18.97 ms** with napi-rs.

These [release builds](https://github.com/farming-labs/blood-js/actions/runs/52947343054) used Blood 0.0.27 and napi-rs 3.18.0 on an AMD EPYC 9V74 (Node 24.22.3) and a virtual Apple M1 (Node 24.24.0). Each case ran 8 warmup batches and 1,922 timed batches per addon. Results vary with size and host. At 1 MiB, all three comparisons were inconclusive on both hosts.

Run `pnpm bench --eager` with Rust installed. See the [method, smaller inputs and repeat runs](https://github.com/farming-labs/blood-js/blob/main/bench/README.md#compare-eager-copies).

## Guides

- [Bindings, TypeScript, callbacks and classes](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md)
- [Workers, cancellation and Blood tasks](https://github.com/farming-labs/blood-js/blob/main/docs/concurrency.md)
- [Blood packages and workspaces](https://github.com/farming-labs/blood-js/blob/main/docs/projects.md)
- [Vite and browser WebAssembly](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#vite-server-imports)
- [Roadmap](https://github.com/farming-labs/blood-js/blob/main/ROADMAP.md) and [design decisions](https://github.com/farming-labs/blood-js/blob/main/docs/decisions.md)

[MIT license](https://github.com/farming-labs/blood-js/blob/main/LICENSE)
