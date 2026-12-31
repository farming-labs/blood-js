# Cross-compile a Windows addon

**Experimental.** Build a `.node` file for Windows x64 or ARM64 from macOS or Linux. Select the CPU of the destination Node process. The generated package needs Node and Windows system libraries, including the Universal C Runtime (UCRT). The builder has no Windows-host mode.

## Prepare the SDK

Start with the [builder setup](deployment.md#set-up-the-builder). Install LLVM's `llvm-ar` and `ld.lld`. Put both on `PATH` or set `BLOOD_LLVM_BIN` to their directory. Use Clang for `CC` and `BLOOD_CC`. The macOS build used Blood 0.0.27, Apple Clang 17, LLVM 22.1.0, Node 24 headers and Node 22.23.5 import libraries.

`BLOOD_WINDOWS_SDK` points to a local directory. Each target needs one MSYS2 prefix with its headers, CRT, winpthreads and compiler-rt 23, plus the corresponding Windows Node import library.

| Target        | MSYS2 prefix  | Node import library  |
| ------------- | ------------- | -------------------- |
| `win32-x64`   | `clang64/`    | `win-x64/node.lib`   |
| `win32-arm64` | `clangarm64/` | `win-arm64/node.lib` |

The optional [SDK setup script](../.github/windows-sdk.sh) downloads the files for both targets into a new temporary directory. It needs `curl`, `shasum` and a `tar` that reads Zstandard archives. The script checks each SHA-256 digest before extraction. Run it from the repository root. The build itself stays offline.

```sh
set -eu
BLOOD_WINDOWS_SDK="$(sh .github/windows-sdk.sh)"
export BLOOD_WINDOWS_SDK
printf '%s\n' "$BLOOD_WINDOWS_SDK"
```

Keep the printed directory and set `BLOOD_WINDOWS_SDK` again in a new shell to reuse it. To remove this SDK, delete only the directory created above and unset the variable.

## Build and check the package

From the repository after `pnpm build`, run these commands in the same shell.

```sh
node dist/cli.js build examples/math.blood --release --async sum --target win32-x64 -o builds/win32-x64
node dist/cli.js build examples/math.blood --release --async sum --target win32-arm64 -o builds/win32-arm64
node dist/cli.js artifacts builds/win32-x64 builds/win32-arm64 -o combined
```

You can also set `target: "win32-x64"` or `target: "win32-arm64"` in [`build()`](../src/index.ts). A missing SDK, a malformed binary or a CPU mismatch fails the build before replacing the destination. The [collector](../src/artifacts.ts) checks the PE32+ DLL header, `node.exe` import and both Node registration exports without executing foreign code. The DLL may also contain Blood's C exports. Only the generated JavaScript API is public.

Copy the entire `combined` directory and [target-host.mjs](../test/target-host.mjs) to the Windows host. Run the matching command there to check the raw addon, CommonJS, ESM, asynchronous sum and cancellation.

```powershell
node target-host.mjs ./combined win32-x64
# On an ARM64 Node process instead
node target-host.mjs ./combined win32-arm64
```

The [desktop CI jobs](../.github/workflows/ci.yml) pack both Windows builds with the Intel Mac build. The [math consumer passed](https://github.com/farming-labs/blood-js/actions/runs/52889824858) on both Windows architectures with Node 24. Each destination installs five tarballs offline and runs the consumer above, the [owned vector, snapshot and eager copy checks](../test/owned-host.mjs) and the [moved vector checks](../test/transform-host.mjs). The [eager example](../examples/eager.blood) tests a synchronous copy and a worker range after the caller changes the input. The [expanded desktop run](https://github.com/farming-labs/blood-js/actions/runs/52907812901) passed both Windows jobs, including keeping a subview of an 8 MiB + 13 byte result alive through garbage collection. Check the individual jobs for your revision before relying on a target.

Release builds for math, byte sums, slices and collections linked on Apple silicon for both targets. The workspace example also built for both CPUs in development mode without changing its lockfile. The math package contains both Windows binaries.

Official Windows x64 Node 22.23.5 ran all four addons under Wine 10 in a Linux guest. The checks covered raw binaries, CommonJS, ESM, Unicode with an embedded NUL, argument errors, offset buffers, asynchronous ownership, callbacks, references, disposal and recovery after a trap. A separate Node worker exercised cancellation, shutdown and reuse. Summing 20 million bytes of 255 returned `5100000000n`.

The four Windows x64 binaries matched the SHA-256 digests of the corresponding files in the nine-target tarballs. The guest used separate Windows package directories. The test covers those binaries and the Windows loaders.

Check the Windows jobs for your CPU and run the consumer in your deployment image. The local Wine test cannot verify a Windows kernel or Windows ARM64.

## Build decision

**Problem.** Blood emits Windows x64 and arm64 objects for its C library target. It cannot emit the static library used by the Linux builder. Its usual linker expects an installed Microsoft SDK.

**Scope.** Allow an explicit Windows destination on a Mac or Linux builder with a prepared SDK. Use Blood's own C ABI and object list, a MinGW UCRT adapter, the matching Node import library and LLVM's PE linker. The build runs offline in a temporary directory. Keep the default host selection and the compiler-free package loader. Windows-host compilation and 32-bit Windows stay outside this experiment.

**Acceptance.** Cross-link a real release addon for both CPUs, check PE architecture, DLL and Node registration metadata, assemble a combined package and inspect the selected loader. Fail before publishing build output for a missing SDK, wrong target or truncated file. Record actual runtime tests separately from compile and link results.
