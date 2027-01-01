# Build and deploy

## Set up the builder

Start on Apple silicon or Linux x64 or arm64 with glibc. Build for [Intel macOS](#build-for-intel-macos) on a Mac. Cross-compile for [Linux](#cross-compile-for-linux) with Zig. Experimental destinations include [Android ARM64](android.md) with a local NDK and [Windows x64 and ARM64](windows.md) with a prepared SDK. Check the [workflow](../.github/workflows/ci.yml) and its [results](https://github.com/farming-labs/blood-js/actions/workflows/ci.yml) before choosing an image.

1. Install Node.js with its development headers. Use Node 22.15 or newer on the 22.x line, or Node 23.5 or newer. Use pnpm 10.9 to work on this repository.
2. Install [Blood 0.0.27](https://github.com/anomalyco/blood/releases/tag/v0.0.27) with its matching standard library. Check `blood --version`. The builder checks `BLOOD_BIN`, then `PATH`, then `~/.blood/bin/blood`.
3. Install Clang 16 or newer for Blood. On macOS use the Command Line Tools. On Ubuntu install Clang, LLD and the build-essential packages. Set `BLOOD_CC` to the Clang executable if it is outside `PATH`. The Node adapter uses `cc` unless you set `CC`. Set `NODE_INCLUDE_DIR` to the directory containing `node_api.h` if your headers live outside the Node installation.
4. If you build the CLI from source, run `pnpm install --frozen-lockfile` and `pnpm build` in this repository.

For `BLOOD_BIN`, `BLOOD_CC` and `CC`, use an executable name on `PATH` or a path such as `./tools/clang`. Relative paths start at the directory where you run the builder. With the published 0.2.0 CLI, use an absolute path for `BLOOD_CC`.

To check a source build, run `node dist/cli.js doctor`. It prints the Node version, host target, header path and Blood version, then compiles a sample in a temporary directory and loads the raw `.node` file. A working setup prints `add(20, 22) = 42`. The check uses the configured local toolchain, skips your project and removes its temporary build. It checks only the native host. The published 0.2.0 CLI predates `doctor`.

Native builds use the Blood compiler's generic CPU selection unless you set `BLOOD_CPU`. The generated package uses Node-API 8. The operating system, architecture and system library versions still matter. Build on your deployment image or the oldest compatible target you support.

### Use the CLI in another project

Install [@farming-labs/blood-js](https://www.npmjs.com/package/@farming-labs/blood-js) as a development dependency. The CLI is `blood-js`.

```sh
npm install -D @farming-labs/blood-js
npx blood-js new math
npx blood-js build math/src/lib.blood --release -o math/dist
node --test math/test.mjs
```

If you built the CLI from this repository, you can also [start a standalone project](usage.md#start-a-project) with `npm run dev` and `npm test`. The npm 0.2.0 starter predates these scripts.

To upgrade, run `npm install -D @farming-labs/blood-js@latest`. To remove the builder, run `npm uninstall @farming-labs/blood-js`. The generated addon continues to work on its own.

### Switch from the GitHub tarball

The original v0.2.0 GitHub tarball installs as `blood-js`. Both packages provide the same CLI. Remove the tarball dependency before installing the npm package.

```sh
npm uninstall blood-js
npm install -D @farming-labs/blood-js
```

| GitHub tarball      | npm package                       |
| ------------------- | --------------------------------- |
| `blood-js`          | `@farming-labs/blood-js`          |
| `blood-js/register` | `@farming-labs/blood-js/register` |
| `blood-js/streams`  | `@farming-labs/blood-js/streams`  |
| `blood-js/vite`     | `@farming-labs/blood-js/vite`     |

Update imports and `node --import` commands. Existing generated addons keep their own names.

### Install a signed release

For the original unscoped package, download `blood-js-0.2.0.tgz` and `SHA256SUMS` from [GitHub Releases](https://github.com/farming-labs/blood-js/releases/tag/v0.2.0) into your app directory. Verify the checksum before installing the builder as a development dependency.

```sh
grep '  blood-js-0\.2\.0\.tgz$' SHA256SUMS | shasum -a 256 -c - &&
  pnpm add -D ./blood-js-0.2.0.tgz
```

### Build the CLI from source

To try local changes, run `pnpm pack --pack-destination /tmp` in the builder repository and install the printed tarball path in the app. The builder includes compiled modules, declarations, native headers and build scripts. It excludes generated addons. When adding a module or native file, update `files` in [package.json](../package.json) and run the [tarball test](../test/pack.test.mjs).

For pnpm upgrades, rebuild and install the new tarball. Run `pnpm remove @farming-labs/blood-js` to uninstall.

## Deploy just the addon

Build in your deployment environment and copy the entire output directory. Keep `index.js`, `index.cjs`, the declarations, `package.json` and the matching `.node` file together. You can also pack that directory as a standalone dependency.

```sh
cd math/dist
npm pack --pack-destination /tmp
```

In a clean Node app on the same target, install the result.

```sh
npm install /tmp/math-0.0.0.tgz
node --input-type=module -e 'import { add } from "math"; console.log(add(20, 22))'
```

The package name comes from the namespace. Its generated `0.0.0` version is for local builds. An ordinary build contains one host binary. The deployed app needs no Blood compiler, C compiler, development headers or build scripts. Smoke-test the actual deployment image before rolling it out. If your bundler strips native files, keep the package external or use the Vite server plugin and preserve the complete server output.

A rebuild replaces files after compilation succeeds. An already running process keeps the version it loaded. To roll back, restore a complete previous package and restart the process. Remove a generated directory only after you have confirmed its ownership and stopped using it.

## Build for Intel macOS

On a Mac with the Command Line Tools, build a separate bundle for each Node architecture. Use `darwin-x64` for x64 Node, including under Rosetta. Omitting `--target` selects the architecture of the running Node process. On Apple silicon, use arm64 Node to run both build commands.

```sh
blood-js build examples/math.blood --release --async sum --target darwin-arm64 -o builds/darwin-arm64
blood-js build examples/math.blood --release --async sum --target darwin-x64 -o builds/darwin-x64
blood-js artifacts builds/darwin-arm64 builds/darwin-x64 -o combined
```

The same combined package passed [the math consumer check](../test/target-host.mjs) on Apple silicon with native arm64 Node and x64 Node under Rosetta. The [Intel macOS CI job](https://github.com/farming-labs/blood-js/actions/runs/52889824858) also installed and ran the desktop math package with Node 24. Check the minimum OS version in your binary with `otool -l builds/darwin-x64/math.darwin-x64.node` under `LC_BUILD_VERSION`. Blood 0.0.27 selected macOS 15.0 in the tested build.

### Why the Intel build uses Clang

Blood 0.0.27 can emit an Intel C library and header but rejects Intel static archives. The builder gives Blood a private [Clang driver](../native/darwin-x64.sh) for this build. At link time it combines Blood's object list into a relocatable object for the Node adapter. Both links use the exact macOS target that Blood selected. The driver delegates to `BLOOD_CC` or `clang`. The adapter uses `CC` or `cc`. No extra library ships with the addon.

Blood forwards the final link through the selected driver with `--release --lto thin`. Without `blood-js build --release`, the Intel build also passes `--opt 0` to Blood and `-O0` to the adapter. If Blood changes its linker arguments or omits the target or object list, the build fails before the output is replaced.

## Cross-compile for Linux

Omit `--target` to build for the current machine. Use `--target` to select a deployment CPU and C library. The Linux tags are `linux-x64-gnu`, `linux-arm64-gnu`, `linux-x64-musl` and `linux-arm64-musl`. Use `gnu` for glibc and `musl` for Alpine. Build `darwin-arm64` on Apple silicon.

A cross build needs LLVM's `llvm-ar` on `PATH` or in `BLOOD_LLVM_BIN` and [Zig](https://ziglang.org/download/) on `PATH` or at the executable path in `ZIG`. The four Linux builds here used Zig 0.15.2. Keep Clang installed for Blood. The builder passes a target triple to Blood and uses `zig cc` for the Node adapter and Linux link step. A matching host build uses the regular C compiler. Use the generic CPU default.

```sh
blood-js build examples/math.blood --release --async sum --target linux-arm64-gnu -o builds/linux-arm64-gnu
```

```js
import { build } from "@farming-labs/blood-js"

const result = build({
  entry: "examples/math.blood",
  target: "linux-x64-musl",
  release: true,
  async: ["sum"],
  outDir: "builds/linux-x64-musl",
})
console.log(result.binary)
```

Keep one output directory per target. Cross builds check the linked file before replacing a working package. Load it in a Node process on the destination. A successful link cannot check the deployment image's runtime libraries. The Vite plugin and direct source imports build for the running host. WebAssembly uses `--wasm` without a native target.

## Combine native builds

Build once per target. Keep the checkout, line endings, builder version and async options identical. Copy each complete output directory to a separate location such as `builds/macos` or `builds/linux-x64`. Use trusted inputs only.

```sh
blood-js artifacts builds/macos builds/linux-x64 -o combined
cd combined
npm pack --pack-destination /tmp
```

The same operation is available in JavaScript.

```js
import { collectArtifacts } from "@farming-labs/blood-js"

const result = collectArtifacts({
  inputs: ["builds/macos", "builds/linux-x64"],
  outDir: "combined",
})
console.log(result.binaries)
```

The collector checks source and binary hashes, file headers, exports, generated loaders and matching declarations without loading foreign code. Hashes detect mistakes and do not authenticate a build. Give it a fresh destination when changing the set of targets. The generated manifest lists paths under `bloodJs.binaries`. The loader selects the current platform and CPU, identifies glibc or the musl loader on Linux and throws `ERR_BLOOD_BINARY` if no target matches. Build and test on the actual target to confirm system library compatibility.

To check the distribution, build `examples/tasks.blood` with `--release` on the three CI hosts. Assemble and pack it once as above. Run the [consumer check](../test/hosts.mjs) from this checkout on each host with the same tarball.

```sh
node test/hosts.mjs /tmp/tasks-0.0.0.tgz
```

The check installs offline with scripts disabled, confirms all three binaries are present and runs the addon with an empty `PATH`. The CI workflow passes this tarball between jobs without publishing it.

To exercise a combined math package, build [math.blood](../examples/math.blood) with `--async sum --release` for every target. Run this on each destination with its expected target tag. The test checks the raw addon, both loaders, byte ownership and cancellation.

```sh
node test/target-host.mjs ./combined linux-arm64-musl
```

## Build for a browser

The WebAssembly build needs a Clang with the `wasm32` backend and a matching `wasm-ld`. Apple's bundled compiler lacks this backend. One macOS setup uses Homebrew LLVM and LLD.

```sh
brew install llvm lld
export BLOOD_WASM_CC="$(brew --prefix llvm)/bin/clang"
export BLOOD_WASM_LD="$(brew --prefix lld)/bin/wasm-ld"
```

On Linux, use Clang and LLD from your distribution. Set the same variables to their executable paths if needed. These overrides let the browser and native builds use different compilers. The [WASI SDK](https://github.com/WebAssembly/wasi-sdk/releases) also supplies these tools. Point `WASI_SDK_PATH` at an extracted SDK or install it under `~/.local/opt/wasi-sdk`. Explicit compiler and linker variables take precedence. The target is `wasm32-unknown-unknown` and the generated module needs no WASI host.

```sh
node dist/cli.js build examples/math.blood --wasm --release -o .blood-js/web
```

Serve the generated files side by side. Use `application/wasm` for the binary. The caller passes bytes to `instantiate` and owns the instance. See the [browser example](usage.md#browser-webassembly).

## Verify a checkout

Run `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `pnpm test`. Tests compile both native and WebAssembly targets. `pnpm test:browser` also needs Google Chrome. The packaging test installs local tarballs offline and runs a consumer with an empty executable search path.

## Diagnose a failure

| Code                 | Action                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| `ERR_BLOOD_ENTRY`    | Check the source path and read permissions.                                                           |
| `ERR_BLOOD_OUTPUT`   | Use a dedicated output directory. The builder refuses unrelated files, links and mismatched binaries. |
| `ERR_NODE_HEADERS`   | Point `NODE_INCLUDE_DIR` at the directory containing `node_api.h`.                                    |
| `ERR_BLOOD_TARGET`   | Check `--target` and the SDK. Set `ANDROID_NDK_HOME` for Android or `BLOOD_WINDOWS_SDK` for Windows.  |
| `ERR_BLOOD_TOOL`     | Check the executable paths for Blood and the C compiler.                                              |
| `ERR_BLOOD_PROJECT`  | Check the workspace members, capabilities and lockfile in the [package guide](projects.md).           |
| `ERR_BLOOD_VALUE`    | Use a `JSValue` from this invocation. Return the original value instead of saving its slot.           |
| `ERR_BLOOD_BUILD`    | Read the compiler diagnostics. `entry.blood` is the staged copy of the source.                        |
| `ERR_BLOOD_BINARY`   | Check the nested cause, copy all generated files and rebuild for the deployment host.                 |
| `ERR_BLOOD_REQUIRES` | Check the condition in the message before the call.                                                   |
| `ERR_BLOOD_TRAP`     | Check what the function expects. For WebAssembly, create a fresh instance.                            |
| `ERR_BLOOD_CLOSED`   | Call `instantiate(bytes)` again after a trapped WebAssembly call.                                     |
