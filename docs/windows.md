# Cross-compile a Windows addon

**Experimental.** Build a `.node` file for Windows x64 or ARM64 from macOS or Linux. Select the CPU of the destination Node process. The generated package needs Node and Windows system libraries, including the Universal C Runtime (UCRT). The builder has no Windows-host mode.

## Prepare the SDK

Start with the [builder setup](deployment.md#set-up-the-builder). Install LLVM's `llvm-ar` and `ld.lld`. Put both on `PATH` or set `BLOOD_LLVM_BIN` to their directory. Use Clang for `CC` and `BLOOD_CC`. The macOS build used Blood 0.0.27, Apple Clang 17, LLVM 22.1.0, Node 24 headers and Node 22.23.5 import libraries.

`BLOOD_WINDOWS_SDK` points to a local directory. Each target needs one MSYS2 prefix with its headers, CRT, winpthreads and compiler-rt 23, plus the corresponding Windows Node import library.

| Target        | MSYS2 prefix  | Node import library  |
| ------------- | ------------- | -------------------- |
| `win32-x64`   | `clang64/`    | `win-x64/node.lib`   |
| `win32-arm64` | `clangarm64/` | `win-arm64/node.lib` |

The following optional setup downloads the files used for both targets into a new temporary directory. It requires `curl`, `shasum` and a `tar` that reads Zstandard archives. It checks each SHA-256 digest before extraction. The build itself stays offline.

```sh
set -eu
BLOOD_WINDOWS_SDK="$(mktemp -d)"
export BLOOD_WINDOWS_SDK
(
  cd "$BLOOD_WINDOWS_SDK"
  while read -r repo sha file; do
    case "$repo" in
      win-*) url=https://nodejs.org/dist/v22.23.5 ;;
      clang*) url=https://repo.msys2.org/mingw ;;
    esac
    mkdir -p "$repo"
    curl --proto '=https' --proto-redir '=https' -fsSL "$url/$repo/$file" -o "$repo/$file"
    printf '%s  %s\n' "$sha" "$repo/$file" | shasum -a 256 -c -
    if [ "$file" != node.lib ]; then
      tar -xf "$repo/$file" "$repo/"
    fi
  done <<'FILES'
clang64 3beee38454e4a2c11856c43b2ad3f932c1580d9d3cea94d895cc1055075bcbac mingw-w64-clang-x86_64-compiler-rt-23.1.8-2-any.pkg.tar.zst
clang64 df01ab25a2989247cd308d5ba9f7a9456b7bad4353fcbbf033339972b5ee3fbd mingw-w64-clang-x86_64-crt-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clang64 9a7df7c1d9cbc364ceb84f0c157f0769f4b51cf1dab40a2bc010fb61d1f7311b mingw-w64-clang-x86_64-headers-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clang64 e24ee23eb633ca08b55fa4d99051b5db3fd68255cde29d61916643ae0ec76314 mingw-w64-clang-x86_64-winpthreads-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clangarm64 09244fc516f19bde607f4c9a0da218cf27bbe12bc40ac498fbb5d54104d0dea5 mingw-w64-clang-aarch64-compiler-rt-23.1.8-2-any.pkg.tar.zst
clangarm64 00b00f9d648a7489830bf9d35392e248e1c6e8c3efd52ca146081b5f963f6133 mingw-w64-clang-aarch64-crt-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clangarm64 b606ff42edcf74181bc22e373f3850b4e80830ed2513c9acdd8f3e513cdfd161 mingw-w64-clang-aarch64-headers-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clangarm64 808e771aefdda294aaf6e68a62b381dcaf5107ca0d51f36880361bf27f3ac7ce mingw-w64-clang-aarch64-winpthreads-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
win-arm64 5378f5bad777b4929d1cd4f58974e0ef03815ce5c159863f1875c4b434460c27 node.lib
win-x64 c243185f2347870cadb637c909bf123fc703dc65dbfa769b17ec45a4b661d782 node.lib
FILES
)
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

Release builds for math, byte sums, slices and collections linked on Apple silicon for both targets. The workspace example also built for both CPUs in development mode without changing its lockfile. The math package contains both Windows binaries. Neither CPU has been verified on a native Windows host. Check your deployment image before relying on it.

## Build decision

**Problem.** Blood emits Windows x64 and arm64 objects for its C library target. It cannot emit the static library used by the Linux builder. Its usual linker expects an installed Microsoft SDK.

**Scope.** Allow an explicit Windows destination on a Mac or Linux builder with a prepared SDK. Use Blood's own C ABI and object list, a MinGW UCRT adapter, the matching Node import library and LLVM's PE linker. The build runs offline in a temporary directory. Keep the default host selection and the compiler-free package loader. Windows-host compilation and 32-bit Windows stay outside this experiment.

**Acceptance.** Cross-link a real release addon for both CPUs, check PE architecture, DLL and Node registration metadata, assemble a combined package and inspect the selected loader. Fail before publishing build output for a missing SDK, wrong target or truncated file. Record actual runtime tests separately from compile and link results.
