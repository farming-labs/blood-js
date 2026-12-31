# blood-js

**Compile [Blood](https://github.com/anomalyco/blood) functions into native Node.js addons with TypeScript declarations.**

Import a `.blood` file during development. Ship a `.node` binary with ESM and CommonJS entry points. Your app runs the compiled code without the Blood toolchain or a JavaScript fallback.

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

## Try it from source

Use Apple silicon or Linux with glibc on x64 or arm64. Install Node.js with headers (22.15+ on the 22.x line or 23.5+), pnpm, Blood 0.0.27 and Clang 16+. See [toolchain setup](https://github.com/farming-labs/blood-js/blob/main/docs/deployment.md#set-up-the-builder).

```sh
git clone https://github.com/farming-labs/blood-js.git
cd blood-js
pnpm install --frozen-lockfile
pnpm build
node --import blood-js/register examples/direct.mjs
```

The first import compiles [math.blood](https://github.com/farming-labs/blood-js/blob/main/examples/math.blood) locally. The example prints `42`, `Hello, JS!` and `6n`. Restart Node after editing the source. Only compile code you trust. A native addon runs with your process's privileges.

To use the CLI in another project, [pack and install the local builder](https://github.com/farming-labs/blood-js/blob/main/docs/deployment.md#use-the-cli-in-another-project).

## Build for production

```sh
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

External results keep their own storage. Use a [plain slice result](https://github.com/farming-labs/blood-js/blob/main/examples/slices.blood) when you need to transfer the buffer to another worker. The [benchmarks](https://github.com/farming-labs/blood-js/blob/main/bench/README.md) compare release addons with napi-rs and include full reads and overwrites.

## Guides

- [Bindings, TypeScript, callbacks and classes](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md)
- [Workers, cancellation and Blood tasks](https://github.com/farming-labs/blood-js/blob/main/docs/concurrency.md)
- [Blood packages and workspaces](https://github.com/farming-labs/blood-js/blob/main/docs/projects.md)
- [Vite and browser WebAssembly](https://github.com/farming-labs/blood-js/blob/main/docs/usage.md#vite-server-imports)
- [Roadmap](https://github.com/farming-labs/blood-js/blob/main/ROADMAP.md) and [design decisions](https://github.com/farming-labs/blood-js/blob/main/docs/decisions.md)

[MIT license](https://github.com/farming-labs/blood-js/blob/main/LICENSE)
