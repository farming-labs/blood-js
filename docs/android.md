# Cross-compile for Android ARM64

**Experimental.** Build an `android-arm64` addon for an Android Node process with Node-API 8, using an Android NDK on the build machine. Run the package on your destination before relying on it.

## Build a package

Start with the [builder setup](deployment.md#set-up-the-builder). Use the macOS or Linux x64 NDK toolchain for the builder. Install the Android NDK separately. The build itself runs offline. Set `ANDROID_NDK_HOME` to the NDK root containing `toolchains/llvm`. This example uses NDK r27c, revision `27.2.12479018`, on macOS.

```sh
export ANDROID_NDK_HOME="$HOME/Library/Android/sdk/ndk/27.2.12479018"
node dist/cli.js build examples/math.blood --target android-arm64 --release --async sum -o builds/android-arm64
node dist/cli.js artifacts builds/android-arm64 -o combined
```

The builder checks `ANDROID_NDK_HOME` first, then `ANDROID_NDK_ROOT`. If both are unset, it checks `ANDROID_HOME` or `ANDROID_SDK_ROOT` for a single NDK in `ndk/<version>` or `ndk-bundle`. Pin the NDK explicitly if you have several installations. An invalid explicit path fails the build. Android builds use the NDK's Clang and LLD for both compilation and linking. Keep the builder's Node development headers installed.

You can also call the JavaScript API.

```js
import { build } from "@farming-labs/blood-js"

const math = build({
  entry: "examples/math.blood",
  target: "android-arm64",
  release: true,
  async: ["sum"],
  outDir: "builds/android-arm64",
})
console.log(math.binary)
```

## Test the destination

Copy the entire `combined` directory and [target-host.mjs](../test/target-host.mjs) to the device. Use an Android Node build with `process.platform === "android"`, `process.arch === "arm64"` and Node-API 8. Run the following command there.

```sh
node target-host.mjs ./combined android-arm64
```

The check exercises the raw addon, CommonJS, ESM, asynchronous byte ownership and cancellation. A Linux Node binary using glibc or musl needs its own Linux package. The build targets Android API 28 and uses 16 KiB ELF load alignment.

### Verification limits

The release builds for math, byte sums, slices and collections passed with Termux's unmodified Android ARM64 Node 24.24 and the Android Open Source Project (AOSP) 9 Bionic libraries. The test ran in an offline Linux guest with 4 KiB pages. It exercised all 30 exports through the raw `.node` files, CommonJS and ESM, then repeated the checks after packing and reinstalling the combined packages offline.

The guest used a Linux kernel. These checks cover the Android user-space libraries and Node runtime. No Android OS image, physical device or kernel with 16 KiB pages was tested. The 16 KiB alignment was checked in the ELF files.

## Build decision

**Problem.** Blood 0.0.27 emits position-independent ARM64 objects and a C header for Android API 28 shared libraries. It rejects Android static archives. Android and Linux musl can both import `libc.so`, so checking that dependency alone would mislabel a package.

**Scope.** Support an explicit Android ARM64 target on macOS and Linux with a local NDK. The [private driver](../native/android-arm64.sh) combines the objects from Blood's response file before Blood removes it. Blood emits a temporary library and C header. The final link combines the captured objects with the Node adapter, which supplies the external callbacks. Only the `.node` file ships with the package's JavaScript and declarations. Keep source imports on supported builder hosts. Android host compilation, 32-bit Android and packaging a Node runtime in an APK are out of scope.

**Acceptance.** Check the Android ABI note, CPU and Bionic dependencies in the ELF program headers. Reject unsupported SDKs or malformed output before replacing the destination. Cross-link the math example with asynchronous sum and check artifact selection, dynamic exports and dependencies. Record actual Node execution separately from compile and link checks.
