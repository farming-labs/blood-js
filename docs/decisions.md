# Decisions

## D001. Let Node load the compiled Blood code.

**Problem.** JS developers want native functions from a plain Blood source file. Source-level imports must preserve native execution. The first package should be useful without a framework.

**Proposed API.** Run `blood-js build math.blood --release`. Expose public free functions from that entry file. Use `--async name` for work that should return a Promise. Register an explicit development hook via `node --import blood-js/register`.

**Design.** Generate a private Blood export wrapper and a Node-API adapter. Use the stock Blood compiler to check the wrapper and produce a static library. Link it into a single addon with the platform C compiler. Generate types and bindings from the same list of exports. Use exact integer ranges and JS bigint for 64-bit integers. Native code runs with the host's privileges. Compile only trusted source. No automatic compiler download or implicit fallback.

**Alternatives.** A separate shared library adds another file to find at runtime. A compiler fork introduces a second toolchain. WebAssembly is a separate browser target. Keep Node in charge of I/O. Use Node-API asynchronous work for selected functions rather than maintaining a second event loop.

**Consequences.** Builders need Blood, Node headers and a linker. The set of initial platforms depends on static library support. Consumers need a prebuilt artifact for their platform. The compiler remains authoritative and unsupported declarations must fail before outputs are replaced.

**Verification.** Check raw addon loading, module imports, declaration errors, invalid input, traps, repeated calls, async completion, and installing packed output into a clean project. Each platform claim requires its own native run.

## D002. Choose the execution target at build time.

**Problem.** Server bundles must find a native binary after deployment. Browser bundles cannot load Node addons. The user must know which environment executes their code.

**Design.** Keep the native build as the default. A Vite server plugin builds the addon and places it alongside server code. Reject client imports of native source. Add an explicit `build --wasm` command and `buildWasm(options)` API. Generate an ES module with `instantiate(bytes)` that accepts the caller's WebAssembly bytes. The caller controls fetching, caching, and creating a new instance after a trap. The module performs no network or filesystem access. Worker-pool options apply only to Node.

**Tradeoffs.** The two targets share Blood declarations, argument validation rules and a generated Blood wrapper. Browser calls are synchronous after initialization. The JS wrapper must copy variable-length values before Blood releases them, refresh memory views after allocations and invalidate the entire instance after a trap.

**Verification.** Move a Vite server build before running it without a compiler. Test browser bindings against a real compiled module, including integer limits, copied bytes, Unicode, a trap, and a fresh instance.

## D003. Preserve optional scalar values.

**Problem.** Using zero for a missing value loses valid numbers and booleans.

**Design.** Represent Blood `Option<T>` for scalars as `T | null` in TypeScript. Require an explicit argument even for `null`. Pass a presence flag and a scalar to the generated wrapper. On return, signal absence to the caller through a per-call callback. This keeps the compiler's private enum layout inside Blood.

**Verification.** Check None, false, zero, each scalar type, incorrect values, and async calls. Reject unsupported nested types at the declaration.
