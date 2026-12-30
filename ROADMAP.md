# blood-js roadmap

**Write an ordinary Blood function and call it from Node.js through a native `.node` addon.**

All six initial milestones are implemented. The [expanded bindings](#7-expand-the-bindings) have separate local verification. The [first complete host run](https://github.com/farming-labs/blood-js/actions/runs/52698411376) passed on Apple silicon and glibc Linux x64 and arm64. See [current checks](https://github.com/farming-labs/blood-js/actions/workflows/ci.yml) for subsequent changes.

## 1. Load a native addon

- [x] Compile a standalone module with stock Blood, generate a C adapter and link one Node-API addon.
- [x] Require the binary directly in a fresh process, return `42` for `add(20, 22)`, reject invalid input, and recover from a trap.

[Native tests](test/native.test.mjs) cover the binary boundary. [Build tests](test/build.test.mjs) cover compiler errors and preserving a working addon during rebuilds.

## 2. Generate bindings and types

- [x] Generate ESM, CommonJS and TypeScript entry points from the same public functions.
- [x] Validate supported signatures, integer limits and argument counts. Give unsupported declarations a file location.
- [x] Type-check consumers in both module systems and generate declarations for source imports.

See [signature tests](test/signatures.test.mjs), [loader tests](test/loaders.test.mjs) and [source declaration tests](test/source-types.test.mjs).

## 3. Import Blood during development

- [x] Load local `.blood` files through `node --import blood-js/register`. Share a native instance between ESM and CommonJS and remove temporary builds before the first call.
- [x] Scaffold a project, rebuild on save, handle a failed edit and recover on the next valid save.

The [hook tests](test/register.test.mjs) verify removal and restart behavior. The [CLI tests](test/cli.test.mjs) exercise real file replacement and a generated project.

## 4. Run selected functions off the JavaScript thread

- [x] Return a Promise for each selected export, copy input bytes before queueing and report errors on the calling thread.
- [x] Test concurrent successes and traps, input mutation, graceful worker shutdown and termination with outstanding work.

The [native tests](test/native.test.mjs) verify Node's async work resource and exercise the worker lifecycle.

## 5. Distribute native packages

- [x] Install the packed builder and the generated addon into separate clean projects. Execute the latter without the compiler on the search path.
- [x] Build and load a real release example on every supported OS and CPU in CI. Document a single-host package and a combined package.

See the [packaging test](test/pack.test.mjs), [example](examples/release.mjs) and [deployment guide](docs/deployment.md). Registry publication is a separate release step.

## 6. Extend the toolchain

- [x] Support Vite Node SSR in development and deployed ESM and CommonJS bundles, including dynamic chunks. Reject native imports in a client build.
- [x] Transfer UTF-8 strings, byte buffers and optional scalars across the boundary, preserving `0`, `false` and `null`.
- [x] Provide an explicit WebAssembly target. Test memory growth, instance recovery and execution in Chrome. A native load failure never changes targets.

See the [Vite](test/vite.test.mjs), [optional value](test/option.test.mjs), [WebAssembly](test/wasm.test.mjs) and [Chrome](test/browser.mjs) tests. The [decisions](docs/decisions.md) explain runtime ownership and the scope of each target.

## 7. Expand the bindings

- [x] Map all ten numeric typed arrays, owned vectors, optional strings and vectors, records, tuples and fieldless enums to checked JS values.
- [x] Expose enums with positional or named data as tagged unions in Node, WebAssembly and TypeScript.
- [x] Convert `Result<T, str>` and a single declared failure type into recoverable JS errors.
- [x] Generate classes with private Blood state, constructors, methods, properties and explicit disposal.
- [x] Preserve JS names, doc comments and async selections across direct imports, builds, Vite and TypeScript.

See the [value](test/values.test.mjs), [record](test/records.test.mjs), [class](test/classes.test.mjs), [annotation](test/annotations.test.mjs) and [Chrome](test/browser.mjs) tests.

## 8. Handle cancellation and JS callbacks

- [x] Accept an optional `AbortSignal` on async calls, including raw addon exports.
- [x] Call JS with numbers, booleans, strings and byte views. Copy variable-length replies and preserve the original thrown value.
- [x] Route a pool worker's callbacks onto the caller's JS thread. Preserve order and wake waiting workers on shutdown.

The [native tests](test/native.test.mjs) cover cancellation and listener cleanup. The [callback](test/callbacks.test.mjs) and [worker callback](test/worker-callbacks.test.mjs) tests exercise replies, failures, concurrency and termination.

## 9. Assemble one package for multiple hosts

- [x] Collect separate native builds and generate a single host-selecting package with ESM, CommonJS and TypeScript entry points.
- [x] Check inputs before replacing output. Exercise missing targets and an offline installation with no compiler.
- [x] Pack the three native builds together once and run the same tarball on every supported host in CI.

See [artifact selection](test/artifacts.test.mjs), [packed installation](test/pack.test.mjs) and the [combined package test](test/hosts.mjs). The last check exercises the selected binary on the running host.

## Remaining coverage

See the [workflow results](https://github.com/farming-labs/blood-js/actions/workflows/ci.yml) for each host and Node version. The current builder has no Windows, musl or cross-compilation target.

For now, start from a standalone file. Project dependency resolution, arbitrary JS objects, generic function bindings, direct stream conversion and awaiting JS Promises from Blood are outside these bindings. CPU work uses the Node worker pool. There is no automatic mapping between Blood's task scheduler and the JS event loop. Registry publication is separate.
