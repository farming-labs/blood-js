# blood-js roadmap

**Write an ordinary Blood function and call it from Node.js through a native `.node` addon.**

All six initial milestones are implemented. The [first complete host run](https://github.com/farming-labs/blood-js/actions/runs/52698411376) passed on Apple silicon and glibc Linux x64 and arm64. See [current checks](https://github.com/farming-labs/blood-js/actions/workflows/ci.yml) for subsequent changes.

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
- [x] Build and load a real release example on every supported OS and CPU in CI. Document one package per host.

See the [packaging test](test/pack.test.mjs), [example](examples/release.mjs) and [deployment guide](docs/deployment.md). Registry publication is a separate release step.

## 6. Extend the toolchain

- [x] Support Vite Node SSR in development and deployed ESM and CommonJS bundles, including dynamic chunks. Reject native imports in a client build.
- [x] Transfer UTF-8 strings, byte buffers and optional scalars across the boundary, preserving `0`, `false` and `null`.
- [x] Provide an explicit WebAssembly target. Test memory growth, instance recovery and execution in Chrome. A native load failure never changes targets.

See the [Vite](test/vite.test.mjs), [optional value](test/option.test.mjs), [WebAssembly](test/wasm.test.mjs) and [Chrome](test/browser.mjs) tests. The [decisions](docs/decisions.md) explain runtime ownership and the scope of each target.
