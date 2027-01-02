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

- [x] Load local `.blood` files through `node --import @farming-labs/blood-js/register`. Share a native instance between ESM and CommonJS and remove temporary builds before the first call.
- [x] Check the host toolchain with `blood-js doctor` by compiling and calling a native addon outside the current project.
- [x] Scaffold a standalone project with a direct source demo and a release addon test. Rebuild on save, handle a failed edit and recover on the next valid save.

The [hook tests](test/register.test.mjs) verify removal and restart behavior. The [CLI tests](test/cli.test.mjs) exercise real file replacement and a generated project.

## 4. Run selected functions off the JavaScript thread

- [x] Return a Promise for each selected export, copy input bytes before queueing and report errors on the calling thread.
- [x] Test concurrent successes and traps, input mutation, graceful worker shutdown and termination with outstanding work.

The [native tests](test/native.test.mjs) verify Node's async work resource and exercise the worker lifecycle.

## 5. Distribute native packages

- [x] Install the packed builder and the generated addon into separate clean projects. Execute the latter without the compiler on the search path.
- [x] Build and load a real release example on the three original CI hosts. Document a single-host package and a combined package.

See the [packaging test](test/pack.test.mjs), [example](examples/release.mjs) and [deployment guide](docs/deployment.md). Registry publication is a separate release step.

## 6. Extend the toolchain

- [x] Support Vite Node SSR in development and deployed ESM and CommonJS bundles, including dynamic chunks. Clean up replaced development addons and reject native imports in a client build.
- [x] Transfer UTF-8 strings, byte buffers and optional scalars across the boundary, preserving `0`, `false` and `null`.
- [x] Provide an explicit WebAssembly target. Test memory growth, instance recovery and execution in Chrome. A native load failure never changes targets.

See the [Vite](test/vite.test.mjs), [optional value](test/option.test.mjs), [WebAssembly](test/wasm.test.mjs) and [Chrome](test/browser.mjs) tests. The [decisions](docs/decisions.md) explain runtime ownership and the scope of each target.

## 7. Expand the bindings

- [x] Convert [Date values](examples/dates.blood) in worker calls, callbacks, records and arrays. [Check](test/dates.test.mjs) invalid dates and the exact millisecond limits.
- [x] Use Blood's own [`std.time.Timestamp`](examples/dates.blood) as a Date. [Check](test/timestamps.test.mjs) the limits of its nanoseconds, rounding before 1970, 15 kinds of values, callbacks, workers, the clock and TypeScript.
- [x] Map all ten numeric typed arrays, owned vectors, optional strings and vectors, records, tuples and fieldless enums to checked JS values.
- [x] Export [string and numeric enum objects](examples/enums.blood) with [checked inputs and read-only TypeScript declarations](test/enums.test.mjs). Choose the number of a variant.
- [x] Export [constants](examples/constants.blood) as read-only values. [Check](test/constants.test.mjs) each supported type, name conflicts and mismatched packages.
- [x] Export the [functions of a struct or an enum](examples/colors.blood) on an object with its name, as in `Color.parse`. [Check](test/type-functions.test.mjs) every kind of type, workers, loaders, combined packages, name conflicts and TypeScript.
- [x] Support [optional records, tuples and enums](examples/nullable.blood) with [explicit nulls in arrays and nested fields](test/nullable.test.mjs).
- [x] Leave out [arguments and properties](examples/defaults.blood) that have a default in Blood. [Check](test/defaults.test.mjs) `undefined`, `null` and inherited values, nested records, workers and TypeScript.
- [x] Let a function [own its arguments](examples/playlist.blood) with `move`, so that it can store or change them without a clone. [Check](test/move.test.mjs) 30 types, callbacks, workers, conditions, defaults, generics, classes and refusals.
- [x] Check a number against the [rule of its Blood type](examples/mixer.blood), such as `self <= 1.0`. [Check](test/refined.test.mjs) every base type and container, callbacks, workers, traps, refusals and TypeScript.
- [x] Pass a [struct around one value](examples/orders.blood) as the value itself with `@js transparent`. [Check](test/transparent.test.mjs) 21 types in options, arrays, maps, boxes, tuples and callbacks, types that contain each other, workers, constants, errors, classes, refusals and TypeScript.
- [x] Check the [conditions of a function](examples/budget.blood) before a call, such as `requires amount <= budget.left`. [Check](test/contracts.test.mjs) every kind of argument and result, instances that stay usable, workers, generics, private functions, packages and declarations.
- [x] Accept [arrays of a fixed length](examples/signing.blood), such as `[u8; 32]`. [Check](test/fixed-arrays.test.mjs) 30 types of items in 8 places each, wrong lengths, callbacks, workers, packages, the greatest sizes, refusals and TypeScript.
- [x] Convert [maps and sets](examples/collections.blood) to plain objects and `Set` values. [Check](test/collections.test.mjs) special keys, nesting limits and containers that would read as empty.
- [x] Accept [plain JavaScript unions](examples/unions.blood) and [reject ambiguous variants](test/unions.test.mjs) before compilation.
- [x] Expose enums with positional or named data as tagged unions in Node, WebAssembly and TypeScript.
- [x] Put the [tag of an enum beside its fields](examples/drawing.blood), as in `{ type: "circle", radius: 4 }`. [Check](test/tags.test.mjs) every container, data in parentheses, callbacks, errors, messages, refusals and TypeScript.
- [x] Pass [trees](examples/outline.blood), which are records and enums that contain their own type. [Check](test/recursive.test.mjs) every container, defaults, instances, callbacks, the greatest depth, objects that contain themselves and TypeScript.
- [x] Accept [boxed values](examples/causes.blood), and leave the `Box` in Blood. [Check](test/boxes.test.mjs) 19 types, options, trees, callbacks, instances, workers, refusals and TypeScript.
- [x] Convert `Result<T, E>` and a single declared failure type into recoverable JS errors. The type can also come from Blood's library, such as `std.json.Bad`.
- [x] Give an [error](examples/errors.blood) the name of its Blood variant as `code` and the data as `value`. [Check](test/errors.test.mjs) every kind of result and data, instances, loops, workers and TypeScript.
- [x] Choose the [JavaScript class](examples/errors.blood) of an error or of one variant, such as `RangeError`. [Check](test/error-classes.test.mjs) functions, methods, constructors, iterators, workers, threads, several error types, refusals and TypeScript.
- [x] Give an [error of the system](examples/files.blood) the code that Node has for the same failure, such as `ENOENT`, and its path. [Check](test/errors.test.mjs) every kind in Node and WebAssembly.
- [x] Fail with [one of several types](examples/files.blood), such as `std.sys.IoError` and `Malformed`. [Check](test/errors.test.mjs) every kind of type and result, private fields, the errors of Blood's library and refusals.
- [x] Choose the [JavaScript name](examples/names.blood) of a type, a field or a variant. [Check](test/names.test.mjs) records, unions, enums, errors, classes, names such as `content-type`, collisions and TypeScript.
- [x] Convert the [variants of an enum](examples/drawing.blood) to one of six spellings, such as `kebab-case`. [Check](test/spelling.test.mjs) words, numbers, tags, error codes, collisions and TypeScript.
- [x] Accept [reserved words](examples/router.blood) as names of fields, variants and methods. [Check](test/reserved-names.test.mjs) keywords of both languages, `r#match`, messages, refusals and TypeScript.
- [x] Convert the names of a whole file to [camelCase](examples/retry.blood). [Check](test/camel-case.test.mjs) functions, classes, parameters, fields, explicit names and collisions.
- [x] Generate classes with private Blood state, [fallible constructors and factories](examples/constructors.blood), methods, properties and explicit disposal.
- [x] Return [instances of other classes](examples/instances.blood) from functions, methods, iterators and workers. [Check](test/instances.test.mjs) missing values, failures, separate environments and released state.
- [x] Return [arrays, records, tuples, maps and enums](examples/instances.blood) that contain instances. [Check](test/instance-results.test.mjs) 70,000 in one result, separate disposal, failures, aborted workers and TypeScript.
- [x] Pass [instances](examples/instances.blood) to functions, methods, constructors and workers. [Check](test/instance-arguments.test.mjs) shared and changed instances, wrong values, overlapping calls, traps and garbage collection.
- [x] Give an [instance](examples/playlist.blood) to a function that owns it with `move`, such as `list.finish()`. [Check](test/moved-instances.test.mjs) receivers, options, constructors, externals, workers, calls that never run, failures, traps, garbage collection and declarations.
- [x] Keep a [file or another resource](examples/lines.blood) in a class and close it with `dispose()` or `using`. [Check](test/disposal.test.mjs) failures, arguments, results, iterators, workers, aborted calls, traps, garbage collection, the end of a thread and a process, WebAssembly and declarations.
- [x] [Chain the calls](examples/table.blood) of methods that return nothing. [Check](test/chaining.test.mjs) subclasses, failures, workers, garbage collection and TypeScript.
- [x] Keep the [constructor of a class](examples/search.blood) inside Blood. [Check](test/sealed-classes.test.mjs) construction, subclasses, tokens without members, workers and TypeScript.
- [x] Run [portable methods and factories](examples/portable.blood) asynchronously with [exclusive access, cancellation and teardown checks](test/portable.test.mjs).
- [x] Keep as many class instances as memory allows. [Check](test/instance-counts.test.mjs) 70,000 at once in Node and WebAssembly, with traps, callbacks, workers and threads that end.
- [x] Run [static methods](examples/static.blood) without class state on [workers and the Blood scheduler](test/static.test.mjs).
- [x] Loop over [class instances](examples/iterators.blood) with `for...of`, or with `for await` on a worker. [Check](test/iterators.test.mjs) early exits, failures, delegation and garbage collection.
- [x] Preserve JS names, doc comments and async selections across direct imports, builds, Vite and TypeScript.
- [x] Refine the [TypeScript type](examples/sorting.blood) of a parameter, a result or a field. [Check](test/declared-types.test.mjs) type parameters, predicates, workers, iterators and text that would break a declaration.
- [x] Show the documentation of [structs, fields](examples/defaults.blood), enums, variants and classes in an editor. [Check](test/documentation.test.mjs) the text and tags that TypeScript reports.

See the [value](test/values.test.mjs), [record](test/records.test.mjs), [class](test/classes.test.mjs), [annotation](test/annotations.test.mjs) and [Chrome](test/browser.mjs) tests.

## 8. Handle cancellation and JS callbacks

- [x] Accept an optional `AbortSignal` on async calls, including raw addon exports.
- [x] Call JS with numbers, booleans, strings and byte views. Copy variable-length replies and preserve the original thrown value.
- [x] Pass [records, unions, tuples, options and collections](examples/callbacks.blood) to a callback and back. [Check](test/callback-values.test.mjs) defaults, identity, wrong replies, getters, workers, awaited replies and TypeScript.
- [x] Let a callback [throw](examples/ledger.blood) with `fails E`, and pass the exception through Blood as a failure. [Check](test/thrown.test.mjs) 22 types, any thrown value, errors of the function, `defer`, memory, instances, workers, Promises and refusals.
- [x] Let a callback return a `Result`, and [handle](examples/ledger.blood) the message of an exception in Blood. [Check](test/caught.test.mjs) 23 types, any thrown value, other callbacks beside it, memory, workers, Promises, aborted calls and refusals.
- [x] Route a pool worker's callbacks onto the caller's JS thread. Preserve order and wake waiting workers on shutdown.
- [x] Queue the calls of a callback that [returns nothing](examples/grep.blood), so that Blood goes on without waiting. [Check](test/queue.test.mjs) every kind of argument, order, a full queue, answers, exceptions, aborted calls, Promises, streams, instances, threads that end and refusals.

The [native tests](test/native.test.mjs) cover cancellation and listener cleanup. The [callback](test/callbacks.test.mjs) and [worker callback](test/worker-callbacks.test.mjs) tests exercise replies, failures, concurrency and termination.

## 9. Assemble one package for multiple hosts

- [x] Collect separate native builds and generate a single host-selecting package with ESM, CommonJS and TypeScript entry points.
- [x] Check inputs before replacing output. Exercise missing targets and an offline installation with no compiler.
- [x] Pack the three native builds together once and run the same tarball on all three CI hosts.

See [artifact selection](test/artifacts.test.mjs), [packed installation](test/pack.test.mjs) and the [combined package test](test/hosts.mjs). The last check exercises the selected binary on the running host.

## 10. Use real projects and richer values

- [x] Build an entry with sibling files, path dependencies and nested workspace packages. Follow changes through the CLI watcher and Vite.
- [x] Use [types from other files](examples/workspace/app/src/model.blood) and packages of the workspace in public functions. [Check](test/modules.test.mjs) every kind of type, indirect packages, workspace members, unloaded files, refusals and the watcher.
- [x] Export the functions and [classes of other files](examples/workspace/app/src/station.blood) and packages with a line above the namespace of the entry. [Check](test/several-files.test.mjs) private names, every kind of class, generics, callbacks, services, workers, names that clash, test files, new files and refusals.
- [x] Specialize one generic function for multiple concrete JS names and TypeScript declarations.
- [x] Preserve UTF-16 code units, validate Latin-1 and accept local file URLs and UTF-8 path bytes. See the [text example](examples/text.blood).
- [x] Decode `std.json.Value` and nested vectors of text, booleans or JSON on native and browser builds with matching TypeScript declarations.
- [x] Preserve arbitrary JS values across one Blood call, including symbols, cyclic objects, callbacks and worker replies. Check the owning call on every lookup.

See [packages](docs/projects.md), [generic exports](docs/generics.md), [JSON conversions](test/json.test.mjs) and [identity tests](test/objects.test.mjs). An opaque `JSValue` lets Blood select a value or give it to JS. Use typed records or callbacks to inspect fields.

## 11. Coordinate parallel work and JavaScript I/O

- [x] Let an export use Blood's own scheduler through an explicit `std.tasks.Tasks` requirement.
- [x] Provide [files](examples/files.blood), the clock, random bytes, sockets and the other services of the system to a function that names them in `needs`. [Check](test/services.test.mjs) every layer, failures, classes, workers, capabilities and refusals.
- [x] Await JS callbacks without occupying the Node worker pool. Test a single-worker process, late replies, direct Promise cycles, aborts and worker shutdown.
- [x] Map Web Streams and async iterables, pipe transforms and let a native producer wait for reader demand.

See [scheduler ownership](docs/concurrency.md), [Promise tests](test/await.test.mjs) and [stream lifetimes](docs/streams.md). Blood owns parallel computation. JS owns the event loop and stream objects. Indirect cycles and underlying I/O still need cancellation.

## 12. Check deployment and performance

- [x] Select Linux x64 and arm64 with glibc or musl. Check the output architecture and dynamic library before combining packages.
- [x] Borrow eligible native input slices and avoid a heap allocation for short synchronous strings. Retain copies when JS could detach a view or a worker needs it later.
- [x] Convert long mixed-language results with bounded UTF-16 storage and compare every Unicode scalar with the JS output.
- [x] Compare real release addons for arithmetic, UTF-8, offset views, a Promise on Tokio and a Promise on the same Node worker pool. Record the before and after timings with controls for noise.

See [Linux build options](docs/deployment.md#cross-compile-for-linux), [target checks](test/target.test.mjs), [slice ownership](test/borrow.test.mjs), [string conversion](test/strings.test.mjs) and the [benchmark method](bench/README.md) and [measured results](bench/results.md). The separate [byte sum experiment](bench/sums.md) runs both languages with the same 8 MiB block size.

## 13. Keep values intact across the boundary

- [x] Bind [ragged typed rows, arrays of records and heterogeneous values](docs/arrays.md). Preserve 64-bit integers, typed views and element identity on the JS thread.
- [x] Check [arrays of tagged enums, tuples and nullable values](test/events.test.mjs) in release builds, worker snapshots, WebAssembly and generated TypeScript.
- [x] Distinguish [symbols, arbitrary-size bigints, objects, the current global, null and undefined](docs/typed-values.md). Keep JavaScript values alive across calls with [explicit references](docs/references.md).
- [x] Store private Blood state in a [typed external](docs/externals.md). Check the originating factory and retire disposed or trapped handles.
- [x] Return [input-backed slices](examples/slices.blood) as independent JavaScript allocations. Keep byte offsets and container types for [ArrayBuffer, DataView and Uint8ClampedArray](examples/views.blood).

## 14. Package native targets and check large buffers

- [x] Assemble the same addon for [macOS arm64 and x64](docs/deployment.md#build-for-intel-macos), [four Linux targets](docs/deployment.md#cross-compile-for-linux), [experimental Windows x64 and arm64](docs/windows.md) and [Android arm64](docs/android.md). Check target metadata and the binary format before combining builds.
- [x] Compare [sumBytes](examples/sums.blood) against both blocked loops. Keep the [three standard runs and extended run](bench/README.md#measure-large-node-buffers) separate. Include odd lengths, offset views and totals above 32 bits.
- [x] Remove one intermediate allocation for synchronous top-level vector results. Compare [copying a vector and returning a slice](bench/copy.md) with the same Rust output contract.
- [x] Return an [external snapshot](examples/snapshot.blood) of an input slice with independent writable storage. Check [ranges, offsets, detachment, workers and WebAssembly](test/snapshot.test.mjs).
- [x] Let [write-heavy callers](examples/eager.blood) request fully materialized slice copies. Measure [copying, reading and overwriting](bench/README.md#compare-eager-copies) including helper CPU.
- [x] Let [owned byte vectors](examples/owned.blood) and [other numeric vectors](examples/move.blood) keep their allocation as a Node Buffer or typed array. Check [live subviews, handle exhaustion, cancellation and teardown](test/owned.test.mjs). [Compare both ownership modes](bench/README.md#compare-owned-byte-vectors) with the Rust addon.
- [x] Accept [moved numeric vectors](examples/move.blood) on free functions. [Test private input copies](test/move.test.mjs) across Node, WebAssembly, callbacks and worker calls.
- [x] Accept [mutable numeric slices](examples/inplace.blood) for synchronous in-place operations. Check [overlap, offsets, errors and recovery](test/inplace.test.mjs).

## Remaining coverage

The [CI matrix](.github/workflows/ci.yml) runs the full suite on macOS arm64 and glibc Linux x64 and arm64. The [first complete desktop run](https://github.com/farming-labs/blood-js/actions/runs/52889824858) passed the installed [math package](test/target-host.mjs) on Intel macOS, Windows x64 and Windows arm64 with Node 24. The [owned byte vector package](test/owned-host.mjs) passed on all three desktop runners in [the expanded run](https://github.com/farming-labs/blood-js/actions/runs/52907812901). The packed vector example also passed in local glibc and musl guests on Linux x64 and arm64. See the [per-revision results](https://github.com/farming-labs/blood-js/actions/workflows/ci.yml) for completed checks.

### Native package checks

The loader selects one binary for the Node process. A successful cross-build checks the file format and metadata. Run the consumer on the intended destination to check the system libraries and Node runtime.

| Target              | Package evidence                                                                                                                                       | Limits                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| macOS arm64         | Math, byte sums, slices and collections ran on Apple silicon with Node 22, 24 and 26.                                                                  | These runs used one Mac.                                                                |
| macOS x64           | The same packages ran under Rosetta. The math package also passed on the Intel runner.                                                                 | The Intel CI consumer covers a subset of the suite.                                     |
| Linux arm64 and x64 | All four packages ran under both glibc and musl on each CPU.                                                                                           | The checks used offline QEMU guests.                                                    |
| Android arm64       | [Termux Node and AOSP Bionic](docs/android.md#verification-limits) loaded all 30 exports.                                                              | The Linux guest used 4 KiB pages. Android devices and 16 KiB kernels remain unverified. |
| Windows x64         | [Windows Node under Wine](docs/windows.md#build-and-check-the-package) ran all four addons and a worker. The math consumer also passed on Windows x64. | The full suite has not run on native Windows.                                           |
| Windows arm64       | The math package passed with native arm64 Node on Windows 11.                                                                                          | The full suite has not run on native Windows.                                           |

### API boundaries

- [Integer bindings](docs/typed-values.md#preserve-large-integers) use JS `bigint` for exact `i64` and `u64` values. A `JSBigInt` slot can carry any size through Blood. JavaScript handles arithmetic beyond the 64-bit bindings.
- [Callbacks and scheduling](docs/concurrency.md) have distinct lifetimes. Use `@js async` for a Node worker, `@js async tasks` for parallel Blood computation and `@js await` to wait for a JavaScript Promise. Aborting a running native job discards its reply. Side effects can still finish.
- [References](docs/references.md) and [externals](docs/externals.md) keep raw addresses private. Pass handles back to their owning addon and dispose of them. Using a native handle as an object prototype can terminate Node 24 before addon code runs.
- [Mutable slices](examples/inplace.blood) require disjoint ranges for every write and a synchronous call. Use a [slice result](examples/slices.blood) for a new independent buffer. [Measurements](bench/README.md#measure-an-independent-buffer-copy) distinguish the cost of an owned vector from a slice copy or a reused destination.

The [napi-rs target list](https://github.com/napi-rs/napi-rs#platform-support) covers additional platforms. Blood 0.0.27 lists no 32-bit Windows, 32-bit Linux, 32-bit Android, FreeBSD, RISC-V, LoongArch, PowerPC or s390x targets. The builder does not offer those targets. Each new target needs a compiler, a linker, a binary check and a Node consumer run. Registry publication is separate.
