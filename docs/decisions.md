# Decisions

## D001. Let Node load the compiled Blood code.

**Problem.** JS developers want native functions from a plain Blood source file. Source-level imports must preserve native execution. The first package should be useful without a framework.

**API.** Run `blood-js build math.blood --release`. Expose public free functions from that entry file. Use `--async name` for work that should return a Promise. Register an explicit development hook via `node --import @farming-labs/blood-js/register`.

**Design.** Generate a private Blood export wrapper and a Node-API adapter. Use the stock Blood compiler to check the wrapper and produce a static library. Link it into a single addon with the platform C compiler. Generate types and bindings from the same list of exports. Use exact integer ranges and JS bigint for 64-bit integers. Native code runs with the host's privileges. Compile only trusted source. No automatic compiler download or implicit fallback.

**Alternatives.** A separate shared library adds another file to find at runtime. A compiler fork introduces a second toolchain. WebAssembly is a separate browser target. Keep Node in charge of I/O. Use Node-API asynchronous work for selected functions. Node owns the event loop.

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

## D004. Carry structured values across the native boundary.

**Problem.** Public functions currently accept a small set of values. Passing numeric buffers, records, callbacks and recoverable errors requires hand-written adapters. JavaScript callers need predictable behavior even when the addon is loaded directly.

**Scope.** Extend the checked declaration model, generated Blood wrappers, native adapter and browser bindings together. Keep simple scalar calls direct. Copy typed views by element kind, offset and length before entering Blood. Flatten records and tuples into typed leaves and reconstruct them in Blood. Fieldless enums use checked variant names. Keep field names and public function names exact. Preserve the distinction between a missing optional value and an empty value.

**Errors and lifetime.** A returned error belongs to one invocation. Throw it in JavaScript or reject the selected Promise. A recoverable error must leave the next call usable. Keep borrowed JavaScript callbacks on the calling thread and prevent escape beyond the invocation. State held by a class belongs to its instance. No process-wide mutable binding state.

**Acceptance.** A single source must drive runtime validation, declarations and generated wrappers. Test actual raw addons, packed consumers, worker calls, browser bindings and TypeScript. Exercise empty, offset, detached, shared and mutated buffers, invalid fields, thrown callbacks, recovery after errors and independent instances. Unsupported combinations must fail before replacing an existing build.

## D005. Cancel a native async call.

**Problem.** A caller can stop awaiting a Promise, but a queued call still consumes a worker and a running call can still deliver an unwanted result.

**Contract.** Accept an optional final `AbortSignal` on each async export, including direct calls to the binary. Validate inputs on the JS thread. Reject an aborted call with `AbortError` and `ERR_BLOOD_CANCELLED`. Skip queueing if already aborted. Ask Node to cancel pending work and discard a running call's result. Never interrupt Blood execution or release live buffers. The completion callback owns cleanup after queueing.

**Verification.** Exercise an already aborted signal, abort before JS completion, a stopped event, normal completion, errors, retained listeners, and worker teardown. Test strict types and confirm the loader still exposes the exact native function.

## D006. Combine separately built native packages.

**Problem.** An application using several hosts needs a different package per host. Installing one package should select the binary for the current process.

**Scope.** Add `blood-js artifacts <dir>...` and `collectArtifacts({ inputs, outDir })`. Use the output of ordinary native builds. Record hashes of the source and binary and the export names in the build manifest. Require identical source, exports and declarations, distinct targets and matching binary headers. Regenerate the loaders without executing inputs. A hash catches accidental mix-ups. Accept builds only from trusted machines.

**Acceptance.** Pack the combined package, install it offline, exercise both JS entry points, check selection without a compiler and reject missing targets. Reject incompatible, malformed or renamed inputs before replacing a working package. Test actual host execution separately from simulated target selection. Collection never publishes.

## D007. Call JavaScript from a worker.

**Problem.** Offloading a callback-taking function must keep JS execution on the caller's event loop. A Blood callback can require the answer before it continues.

**Design.** Pass scalar arguments and results through a Node-API thread-safe function. A worker waits for one synchronous JS reply at a time. The caller's event loop never waits on a worker. The request stays on the waiting thread's stack. The JS handler captures the first exception and unblocks Blood with a failed call. Cancellation suppresses pending callbacks. Teardown wakes a waiting worker before the channel or its synchronization primitives can be reclaimed.

**Tradeoff.** A round trip occupies a worker. Use coarse callbacks and return values synchronously. Promise-returning functions need a different Blood type and scheduling model.

**Acceptance.** Check ordered replies and progress, nested sync calls, scalar validation, thrown objects and primitives, cancellation, multiple callbacks, concurrent jobs, worker exit, forced termination with a pending request, and reuse after failure. A direct callback in a synchronous binding still runs inline.

## D008. Retire a class instance after a native trap.

**Problem.** A trap can cross a method while its state is checked out. Blood then refuses to borrow or drop that handle. This also happens when a JS callback throws inside a method.

**Design.** Box an optional instance. A method checks out the value and restores it on normal return, including a declared error. On an escaping trap, preserve the pending exception, return an empty value to the taken slot and retire the slot. Future calls fail with `ERR_BLOOD_DISPOSED`. Never guess the contents of interrupted mutable state. WebAssembly already closes the whole instance on a trap.

**Verification.** Trigger an assertion inside a mutation and throw from a callback. Check the first error, later method calls, disposal, unrelated instances and continued access after declared errors.

## D009. Keep an export's JS settings in the Blood source.

**Problem.** A direct import always runs synchronously, and one Vite async list cannot describe several modules with distinct functions. Renaming a JS binding requires changing the Blood API.

**Design.** Read an optional `/// @js async name=publicName` directive on a public function. Both settings are optional. Use standard documentation comments so the file remains valid standalone Blood. Keep the original name for Blood calls. Copy the remaining documentation into TypeScript. Attach both to a declaration by Blood's own rule for documentation, which allows attributes on either side. Add explicit CLI or API async names to the selected set. Require JS names in those lists.

**Acceptance.** Test direct imports, a raw addon, a mixed Vite project, TypeScript and WebAssembly. Reject invalid directives, duplicate JS names, async methods and async WebAssembly builds. Reject a directive that no exported declaration uses, because ignoring one silently changes what JavaScript receives. Keep ordinary functions synchronous and named exactly as written.

## D010. Expose class properties through explicit methods.

**Problem.** Some properties require validation or derived values. Exposing raw fields would leak layout and bypass Blood's checks.

**Design.** Use `/// @js get name=current` and `/// @js set name=current` to pair an instance getter and optional mutable setter. Require the getter to return a value and take no extra parameters. The setter accepts the same type and returns unit. Keep existing methods unchanged. Both operations share method validation, error handling and disposal.

**Verification.** Check read-only properties, updates, independent state, invalid assignments and disposal across native, browser and TypeScript consumers. Reject missing or mismatched pairs at the declaration.

## D011. Copy variable-length callback values.

**Problem.** A JS callback can use a string or byte view after the Blood stack frame returns. A native worker cannot retain a pointer to JS-owned memory.

**Design.** Encode strings as UTF-8. Copy inputs before calling JS. Copy a returned string or selected byte range into per-callback storage before resuming Blood. Report its length and transfer it into a newly allocated Blood buffer. Release temporary storage after copying or on any earlier exit. Use the same protocol in WebAssembly.

**Verification.** Check repeated calls with different lengths, Unicode and embedded NUL, empty data, offset views, detached or shared buffers, mutation after return, async cancellation and invalid replies. Exercise Node, Chrome and TypeScript.

## D012. Accept owned numeric vectors as arguments.

**Problem.** The binding can construct a vector in a record and return it, yet rejects the same type as a top-level input. This also blocks optional vector inputs.

**Design.** Reuse the checked view copy and the existing record conversion to produce `Vec<T>` in Blood. Prefer a slice when the function only reads the input. Preserve `null` independently of a zero-length buffer. Keep the exact typed array and range checks.

**Verification.** Test each numeric vector type, optional vectors, offset, shared and detached views, synchronous and async calls and a browser build.

## D013. Exercise one native package on all three hosts.

**Problem.** Selecting a filename under a simulated platform cannot establish that the packed addon links and runs on that host. Three independently packed packages cannot catch a missing file in a combined distribution.

**Design.** Build the same tasks example on each supported host with Node 24. Assemble the three outputs once and pass the same tarball to each test job. Keep the workflow read-only and expire the intermediate artifacts after one day. No registry or installation hooks are needed.

**Verification.** Fail on a missing target or file. Install offline in an empty directory. With an empty executable search path, check that ESM, CommonJS and the matching raw addon share their exports. Run a synchronous call and an async callback, then verify exception identity, cancellation and recovery.

## D014. Preserve the selected variant and its data.

**Problem.** A string is enough for a unit enum. An enum carrying a reading, an error message or a pair also needs to preserve the payload and its type.

**Design.** Keep strings for enums made entirely of unit variants. For mixed or data-carrying enums, generate a TypeScript discriminated union with a literal `tag`. A single positional field becomes `value`, several fields become a tuple and named fields become a nested object. Unit cases omit `value`. Pass a checked variant index and a fixed set of argument slots across the ABI. Only inspect, copy or decode the selected payload. Keep the same representation on native workers and in WebAssembly.

**Verification.** Round-trip all forms through the raw addon, an async export and a browser. Include nested records, offset views, empty strings, missing or inherited fields, throwing getters, invalid tags and a second valid call. Check TypeScript narrowing and rejection of mismatched payloads. Reject recursive layouts and borrowed fields at the declaration.

## D015. Keep Blood type names distinct from the host's types.

**Problem.** A public `Promise` or `Uint8Array` in Blood can change the meaning of a generated declaration. A public `Bindings` can also collide with the WebAssembly module interface.

**Design.** Preserve public names. Qualify host types through `globalThis` where needed. If a user type occupies `Bindings`, give the generated interface the name `$Bindings`. Blood identifiers cannot start with a dollar sign.

**Verification.** Type-check a strict consumer that uses both the Blood types and the corresponding host types, including the result of an async call, a typed view and the object returned by `instantiate`. Check that an ordinary module still exports `Bindings`.

## D016. Let a native callback return a JavaScript Promise.

**Problem.** A synchronous callback cannot wait for JavaScript I/O. Blocking a Node pool thread until a Promise settles can deadlock if the callback itself needs the pool.

**Design.** Mark a free function with `/// @js await`. The export returns a Promise and accepts either immediate or promised callback replies. Keep `@js async` calls on the normal worker pool with their existing reply contract. Give each awaiting invocation a joinable native thread. Keep JS functions, values and Promise handlers on the caller's event loop. Suspend the Blood thread until a typed reply, rejection, abort or shutdown. Detach both settlement handlers before releasing the native frame. A late result must never resume a second invocation.

**Acceptance.** Run the raw binary and direct imports with synchronous and promised numbers, strings, byte views and unit replies. Check rejection identity, invalid replies, nested calls, concurrency, listener removal, aborts before and during dispatch, late settlement and worker termination. With one libuv worker, JS must be able to read a file while Blood waits. Browser builds continue to reject native asynchronous bindings.

## D017. Pass JavaScript values through Blood without losing identity.

**Problem.** Typed records copy their fields. Maps, cycles, functions, symbols and objects with private state need to stay in their original JavaScript environment.

**Design.** Let a Blood binding use a call-scoped `JSValue` to pass a JS value through Blood and into a callback. Give Blood an opaque integer slot, never an address. Keep the actual values on the JS thread. Validate slot ownership on every lookup and release the entire table on every exit. TypeScript describes an unknown JS value as `unknown`. Use a concrete type when Blood needs to inspect the contents itself.

**Verification.** Check identity, distinct invocations, invalid slots, JS-produced values, nested values, traps, cancellation, raw exports, typed consumers and a browser build. Async callbacks must see the original JS object, while ordinary checked records and typed arrays keep their existing copy semantics.

## D018. Borrow plain synchronous slice arguments.

**Problem.** The native adapter allocates and copies every typed array. A synchronous read-only Blood slice needs access only until the function returns.

**Scope.** Borrow an attached, unshared typed view only for a synchronous free function with plain inputs. Keep the arguments rooted. Keep copying for workers, callbacks, JS values, methods, owned vectors and structured arguments whose getters could detach the backing store. Keep output allocation independent. The WebAssembly adapter must still copy into its own memory.

**Acceptance.** Inspect generated calls and run a release addon. Check offsets, zero length, invalid types, detachment and shared storage. Detaching the source from a callback or a later getter must leave the snapshot intact. Compare against the same release fixture before this change and against a Rust addon with a borrowed slice.

## D019. Select Linux native targets explicitly.

**Problem.** Requiring one build machine per destination makes a combined package hard to reproduce. Two Linux systems can share a CPU but require different C libraries.

**Design.** Default to a host build. Accept an explicit Linux target with x64 or arm64 and either GNU libc or musl. For another target, pass the corresponding triple to Blood and use Zig's C driver to compile and link the same Node-API adapter. Keep the default host compiler for native builds. Use each file's ELF architecture and dynamic C library dependency to check combined packages. Reject an ambiguous runtime, target, or library. Browser builds cannot select a native target.

**Acceptance.** Check the CLI, API, emitted filenames, file format, architecture, library and package selection. Reject a relabeled file, unknown libc, missing tools and unsupported flags without replacing a working output. Exercise the packaged code in Linux with the C library it selected.

## D020. Decode structured JSON and nonnumeric vectors.

**Problem.** Opaque values preserve identity but do not expose elements to Blood. Structured values with unknown keys and ordinary string and boolean arrays need a value conversion.

**Design.** Send UTF-8 JSON to Blood's standard decoder for `std.json.Value`, `Vec<str>` and `Vec<bool>`. Encode replies with the same standard library. Run JS serialization on the calling thread before queueing. Check values during serialization so getters are read only once. Disable direct slice reads for calls that can invoke a getter or `toJSON`. Preserve numeric vectors as typed arrays. TypeScript uses recursive JSON, string arrays and boolean arrays. Use an opaque value to retain JS identity.

**Verification.** Test native and browser calls with nested keys, Unicode, empty and missing arrays, invalid element types, cycles, non-finite values, trap recovery, detached sibling views and mutation after queueing. Compile a strict TypeScript consumer. Retain negative coverage for unsupported vector element types.

## D021. Declare the encoding or path at the type boundary.

**Problem.** UTF-8 replaces unpaired UTF-16 surrogates. A raw byte vector cannot tell the generator whether JS expects bytes, Latin-1 text or a file path.

**Design.** Recognize only explicitly marked public wrappers. Latin-1 and UTF-16 map JS strings to owned integer vectors. Reject characters outside the Latin-1 range. Keep UTF-16 code units intact. A path carries UTF-8 text, accepts a string, local file URL or UTF-8 byte view as a top-level parameter, and returns a string. It confers no filesystem capability. Disable borrowing when converting a path can call JavaScript. Ordinary structs and numeric vectors retain their behavior.

**Verification.** Test each wrapper with native and browser builds and inspect the generated declarations. Exercise empty values, NUL inside text, unpaired surrogates, non-Latin input, high bytes, URL escaping, invalid protocols, malformed UTF-8, offset views, async ownership, invalid declarations and ordinary unmarked records.

## D022. Bound the cost of returning long native strings.

**Problem.** Converting a long mixed-language greeting from UTF-8 in Node takes enough time to dominate the measured native call. The same export also handles short ASCII strings, embedded zeroes and characters outside the basic multilingual plane.

**Scope.** Keep the Blood ABI and ordinary JS string contract. For medium and long non-ASCII results, decode valid UTF-8 into a bounded temporary UTF-16 buffer on the JS thread and pass its explicit length to Node. Let Node handle short strings, very large strings and any malformed sequence with its existing replacement behavior. Keep exact code units available through the separate UTF-16 wrapper. No new persistent buffers or state across calls.

**Acceptance.** Compare every Unicode scalar with the JavaScript result, exercise both size boundaries, errors, callbacks and workers, and check malformed byte sequences against Node directly. Measure actual release addons against the previous code and the same Rust reference with paired controls. Check short, ASCII, mixed and supplementary text separately and retain unfavorable results.

## D023. Preserve the depth of JSON-compatible vectors.

**Problem.** A binding that consumes rows of strings or booleans currently has to accept an untyped JSON value. The declaration loses the row shape and a wrong row can reach Blood.

**Scope.** Extend the existing JSON conversion to vectors of JSON values and nested vectors of text, booleans or JSON. Keep typed arrays for single numeric vectors. The later [typed row binding](arrays.md) preserves nested numeric vectors and BigInt values through a separate binary representation. Validate the serialized snapshot on the caller's thread before queueing or entering WebAssembly. Getters must run only once. Check the declared depth at build time.

**Acceptance.** Round-trip ragged and empty rows, tuples of vectors, heterogeneous JSON, generic instantiations and optional outer arrays in native and WebAssembly calls. Verify snapshots for workers, verify TypeScript errors, and exercise wrong depths, invalid elements, sparse rows, throwing accessors and the call after a failure.

## D024. Preserve JavaScript byte container types.

**Problem.** A raw buffer, a DataView and a clamped byte array carry different contracts. Converting them all to a Uint8Array at each call loses both the result type and the intended extent of an offset view.

**Scope.** Mark a named Blood wrapper with a single owned `bytes: Vec<u8>` field. The adapter validates the JavaScript container with intrinsic operations, snapshots only the visible bytes and returns a fresh, independently owned container of the declared type. Keep ordinary byte slices and vectors unchanged. Reject shared and detached storage before entering Blood.

**Acceptance.** Build a release addon and a WebAssembly module. Check offset, empty and large views, shadowed metadata, wrong types, detached and shared storage, mutation during worker calls, recovery after rejection and generated TypeScript declarations. Verify the packaged builder with a clean consumer.

## D025. Write a synchronous vector result into its final JavaScript storage.

**Problem.** A generated native call currently copies a returned byte slice into malloc storage on the way out of Blood and then copies the same data into a new JavaScript allocation. Large results pay for two copies after the function has finished its own work.

**Scope.** Give a synchronous top-level numeric vector result a destination on the calling JS thread. Copy it into an ordinary Node Buffer, typed array, ArrayBuffer or DataView while Blood still owns the source. Keep worker results staged until completion on the JS thread. Keep the existing paths for strings, nested values, errors and callbacks. No JavaScript view can outlive borrowed Blood memory.

**Acceptance.** Check generated ownership, large offset ranges, repeated mutation, empty buffers, all typed outputs, missing values and errors. Exercise sync, worker and WebAssembly cases with a packed consumer. Compare the same release fixture before and after the change, keeping every batch and checking results.

## D026. Accept input-backed result slices.

**Problem.** A Blood function that selects a range has to allocate a vector solely for export. The bridge already consumes each result while its source is alive.

**Scope.** Accept a top-level numeric slice result when the function has a matching input slice. Blood's ownership checker verifies the origin. Keep rejecting borrowed fields, input-free slice results and borrowed callback replies. The JS result owns a copy, even if Blood returned the whole input. Native workers continue to snapshot input and stage results off the JS thread.

**Acceptance.** Test offset and empty subslices, full copies, non-byte views, mutation and detachment, a worker call, generated declarations, ordinary error recovery and WebAssembly. Check that the compiler rejects a slice backed by a local allocation. Compare the same input and output contract to the owned return.

## D027. Let a synchronous function write to a caller's typed array.

**Problem.** Repeatedly transforming a large buffer currently requires allocating a result for each call. Blood and the C ABI support mutable slices. The current parser rejects them.

**Scope.** Accept `mut bytes: [T]` for numeric slices on synchronous free functions with only slice and scalar arguments. No JS callback, worker, object getter or receiver can run while native code borrows the bytes. Reject shared buffers, detached views, mismatched element types and overlapping ranges whenever either range is mutable. Read-only ranges may overlap. Node writes directly to the supplied view. WebAssembly checks the same constraints, then copies the selected bytes into linear memory and writes back on exit. As in Blood, a declared error or trap does not undo writes already made. Validation errors must leave all inputs untouched.

**Acceptance.** Test a release build of a native addon and a browser build with offset and empty views, signed and byte data, two outputs, shared and transferred buffers, overlap across element sizes, a partial write followed by an error or trap, generated declarations and both async selection paths. Verify a packed builder and run the existing borrow and callback tests. Measure reused storage separately from a fresh result.

## D028. Hand an owned byte vector to a Node Buffer.

**Problem.** A plain `Vec<u8>` crosses the native boundary through a copy so that the result can be transferred to a worker. An external Node Buffer can retain the original allocation, but Node rejects transfers of its backing store. Changing every vector would break existing callers.

**Decision.** Allow `/// @js external` on a free function with an owned `Vec<u8>` result. Request a shared Blood box for each nonempty result. If Blood cannot issue a handle, use the usual native staging allocation and give it to the same external Buffer. This keeps ownership and transfer rules identical even when all 65,535 handles are live. A mutable borrow makes the vector writable before the bridge records its address. Keep the box alive and untouched until Node releases the backing store. Only the JavaScript thread creates the Buffer. A cancelled call, failed conversion or teardown releases an unpublished box. A successful call transfers ownership to the Buffer finalizer. An empty vector needs no owner. Reject an unsupported Node host explicitly. WebAssembly continues to copy into a fresh Uint8Array. Regular native vectors and slices keep their existing transfer behavior.

**Alternatives.** Retaining a pointer into a borrowed slice would outlive the borrow. Calling C `free` on a Blood allocation would bypass its allocator. A per-environment cache of completed results added retained memory without a repeatable improvement in a local trial.

**Verification.** Check the public signature, rejected types, unchanged transferable returns, shared subviews after collection, more live buffers than available handles, constants, exceptions, asynchronous handoff, cancellation, worker shutdown, loader identity, direct imports and a packed build. Compare the same Blood body with the two ownership rules and the Rust release addon. Keep all observations and repeat the experiment independently.

## D029. Move an owned vector into a Blood function.

**Problem.** A binding rejects `move bytes: Vec<u8>`. A caller who wants to edit a private copy and return it has to write a separate slice wrapper.

**Scope.** Accept `move` on a numeric vector parameter of a free function. Copy the selected range into a fresh Blood vector, then move that local into the function. JavaScript retains its original view. On plain synchronous calls, borrow the view only until Blood initializes the vector. Keep the existing snapshot when a worker, getter or JS callback can intervene. Preserve the normal and external result policies. A slice or an optional vector cannot supply an unconditional owned vector.

**Verification.** Require a typed-array parameter in the declaration. Check a release addon and WebAssembly for offset and empty views, same-view inputs, a modified copy, a non-byte element type and mismatched views. Check async snapshotting, reject mixed ownership modifiers and inspect the generated native calls for intermediate copies.

## D030. Preserve element types on external numeric vectors.

**Problem.** A moved numeric vector can be edited privately in Blood, but only a byte vector can return its allocation directly to Node. Other element types require a second copy.

**Scope.** Extend D028 to free functions returning a numeric `Vec<T>` directly or through `Result`. Keep a matching typed Blood owner and finalizer per element type. Pass element counts to Blood and byte counts to Node. Use the external Buffer backing store for every nonempty native result. Return the Buffer for `u8` and create the corresponding typed view for every other element. Node owns the backing store as soon as it accepts the Buffer, including if constructing the typed view fails. Ordinary results stay transferable. WebAssembly still copies. Borrowed slices, optional vectors and composite elements stay outside this contract.

**Verification.** Check every numeric kind in release and WebAssembly builds, including offsets, bit patterns, empty results, independent views and generic exports. Require that nonempty native results reject transfers and that a subview survives collection. Exercise an async result, cancellation, a declared error, worker shutdown, exhausted handles and a packed consumer. Compare the byte path with the same Rust fixture.

## D031. Build a numeric vector directly from the selected JS view.

**Problem.** An ordinary `Vec<T>` argument on a plain synchronous call copies the selected range into a native staging allocation. Blood immediately makes another copy with `to_vec()`. The first allocation has no remaining consumer.

**Scope.** Extend D018 to ordinary and optional numeric vectors using the same lifetime check as D029. The generated adapter can borrow the JS view until the Blood wrapper constructs its private vector. The Blood function still receives an owned vector. Keep copying for workers, JS callbacks, receivers and arguments that can run a getter. Preserve the separate conversion and release paths for encoded strings, byte containers and WebAssembly.

**Verification.** Inspect generated native and Blood calls for a single vector initialization without staging. Test empty and offset inputs, absent optional vectors, independent results, shared and detached views, and detachment during a later getter or callback. Compare release builds from identical source before and after, then check a packed consumer.

## D032. Return the owner with the external vector.

**Problem.** D028 creates a shared handle, claims it again to obtain a writable view, then restores it. The wrapper already owns the vector exclusively when it starts this sequence.

**Scope.** Ask Blood for writable storage before moving the vector into its shared box. A move transfers the vector's backing allocation. Keep the view separate from the native copy slot. Return the handle through the native function result. Only a nonzero handle permits Node to use the view. On a trap or failed allocation, never read or free the provisional pointer. An exhausted table still uses the independent native copy. Release either owner exactly once. WebAssembly and ordinary results keep the existing paths.

**Verification.** Inspect both sides of the generated call for a single ownership transfer. Test writable constants, held subviews, more live results than available handles, rejected calls, worker teardown, typed arrays and packed consumers. Compare the release addon with the previous implementation and the Rust fixture.

## D033. Move a private vector snapshot to the worker.

**Problem.** A worker needs a snapshot before JavaScript can mutate or detach a view. For numeric vector parameters the C adapter copies the full input, then the worker copies that allocation into Blood. Both allocations stay live while the function runs.

**Scope.** Construct a private numeric vector at the time the adapter reads the argument. Use a shared Blood handle to transfer the vector to the worker. The worker consumes it once. Keep ownership in the task until then, including on failed validation, abort and teardown. For an empty view pass an empty slice. If Blood cannot issue a handle, keep the existing native snapshot and reconstruct the vector on the worker. Propagate traps. Preserve the separate paths for slices, text conversions, byte containers and synchronous calls.

**Verification.** Inspect generated code and test ordinary, optional and moved vectors through both async selection paths. Verify immediate mutation and detachment, overlapping views, rejection, cancellation before and after queueing, exhausted handles, traps, worker shutdown and an installed package. Compare the same offset input using the earlier release build and a worker that takes a single owned copy in Rust.

## D034. Initialize byte containers from their visible range.

**Problem.** An `ArrayBuffer`, `DataView` or `Uint8ClampedArray` wraps a private `Vec<u8>`. The reader currently stages the bytes in C before initializing that vector.

**Scope.** Split validation from copying for buffers and reuse the typed-array reader for clamped views. Apply D031 to plain synchronous calls and D033 to workers. A stack-local view in the worker argument reader must be consumed immediately, before another argument or the abort signal can run JavaScript. Preserve the staged reader for reentrant calls and list encoding. No borrowed JS address goes into a queued task.

**Verification.** Check the generated calls, offset and empty views, overridden getters, shared and detached inputs, detachment during validation and the queued result. Run the native, WebAssembly and packed examples. Compare release builds on the same offset DataView.

## D035. Read typed-array metadata once.

**Problem.** Every typed-array input makes a separate type query before asking Node for the element kind, count, address and backing store. It also queries detachment for nonempty views even though detaching resets the element count.

**Scope.** Use the metadata query to reject non-typed values. Preserve the public type error, check the exact element kind, reject shared backing stores at every length and reject a missing address on a nonempty view. Distinguish an attached empty view from a detached view through the explicit detachment query. No property access or callback may intervene.

**Verification.** Count Node-API calls in the built adapter. Test ordinary and offset views, proxies, forged prototypes, shared and transferred storage, invalid arguments and empty views through each supported Node major. Repeat the unmodified owned-copy benchmark.

## D036. Copy byte containers straight into the list.

**Problem.** A nested byte container is copied into a temporary native allocation and immediately copied again into the list writer. Each element adds one allocation the size of the selected range.

**Scope.** Use the same immediate copy as numeric typed rows. Validate the current view, then append its element count and visible bytes before reading the next JS property. The list owns the copy. Keep text conversion and the list wire format unchanged.

**Verification.** Count the temporary allocations for pairs of large buffers, data views and clamped arrays. Test a later getter that detaches the preceding input, independent results, empty rows, shared backing stores and queued lists. Exercise the packed addon.

## D037. Capture owned vectors before reentering JavaScript.

**Problem.** A synchronous binding that reads properties or accepts a callback stages a numeric input in C. Blood then copies that temporary into a private vector. A borrowed pointer cannot survive a getter that transfers the backing store.

**Scope.** Reuse the D033 snapshot for owned numeric inputs and byte containers whenever a native call cannot borrow its inputs for the whole validation step. Capture the visible range before the next argument. Drop an unconsumed owner on any failure. Preserve the native fallback when handles are exhausted, the C copy for borrowed slices, the direct path for plain calls and the WebAssembly ABI.

**Verification.** Count full-size allocations in release addons before and after. Detach a view from a getter and a callback. Exercise missing and empty vectors, a later validation failure, nested calls, callback exceptions, traps, handle exhaustion and a packed consumer.

## D038. Return independent external snapshots of numeric slices.

**Problem.** A function that selects an input range can return a slice, but D026 always creates a transferable JS copy. D028 avoids the extra copy for a vector that already exists. Converting a borrowed range to a vector just for export still touches every byte before the caller can inspect the result.

**Decision.** Extend `@js external` to numeric slices on free functions with a matching slice input. Let Blood compute and validate the range. While it is live, capture an independent snapshot in the adapter. On macOS, use `mach_vm_copy` for whole interior pages of selections at least 2 MiB long. Copy the partial edges explicitly so unrelated bytes never become part of the mapping. Small ranges, other platforms and unavailable VM copies use one private allocation and a byte copy. Reuse external vector publication, typed views, cleanup on failure and the backing store finalizer. A nonempty result is writable, has offset zero, and cannot be transferred. An empty result needs no owner.

**Limits.** Snapshotting can defer work until a read or write. Prefer a vector for transforming data or an ordinary slice result when transferring the copy. Keep the D028 vector path, ordinary slices, worker input snapshots and WebAssembly behavior intact. Benchmark slice snapshots separately from the existing owned-vector comparison.

**Verification.** Check offset ranges on both sides of the threshold, writes to the source and result, multiple live outputs, retained subviews, detachment, errors, aborts, collection and worker shutdown. Verify native and Wasm results and packed consumers. Compare the same independent Buffer contract with the Rust release addon for return, full read and overwrite.

## D039. Reuse a complete private slice on return.

**Problem.** A worker or reentrant call needs a private input before JavaScript can detach it. D038 creates a second snapshot when Blood returns the entire saved view. That adds another allocation and, on hosts without page copies, another full byte copy.

**Decision.** Capture matching numeric slices with the D038 allocator at the same validation step as before. Keep their owners on the call. When Blood returns a nonempty view with the same element type, pointer and length as one of those private inputs, move that owner to the result. Clear the input owner before publication. A subrange still receives its own exact-sized snapshot. Never move a borrowed JS view. Keep other arguments, ordinary slice results, vectors and WebAssembly unchanged.

**Verification.** Count full copies, mappings and releases on the native and fallback paths. Test multiple candidates, subranges, typed views, detachment, reentrant exceptions, failed validation, traps, cancellation, publication failure and worker teardown. Compare paired release builds and check installed packages.

## D040. Materialize external slices before returning them.

**Problem.** The D038 snapshot can defer copying until a write. A caller that edits the entire result pays for those page faults during the edit. Constructing a vector also copies every byte, even if the caller only wants a slice.

**Decision.** Accept `/// @js external eager` on a free function returning an input-backed numeric slice. Copy the selected bytes into private writable storage before returning to JavaScript. Use the same policy for the D039 input capture and keep its exact-match ownership transfer. Preserve the existing behavior of `external` alone, vector results, transferable results and WebAssembly. Reject the setting on other signatures.

**Cost.** Large copies can use up to three participants including the calling thread. They take disjoint blocks of the destination, finish before the source can expire and never call Node or Blood from a helper. This can trade more CPU time for lower elapsed time. Small copies and hosts without a parallel path use a single byte copy. A caller that already owns the destination can avoid allocation with a mutable slice.

**Verification.** Count actual bytes copied and check that the eager path never requests a page snapshot. Cover offset ranges, odd lengths, non-byte slices, reentrant and worker inputs, allocation failure, collection, detachment and concurrent calls. Compare independent release buffers with the unchanged Rust implementation for the copy, a full read and a full overwrite. Report aggregate process CPU alongside elapsed time and the same-addon control.

## D041. Keep the lifetime of copy helpers local to the call.

**Problem.** D040 passes a stack job and borrowed storage to helper threads. A Linux process can [change its default thread attributes](https://man7.org/linux/man-pages/man3/pthread_setattr_default_np.3.html). Creating detached helpers would prevent the caller from joining them before the job and storage expire.

**Decision.** Create Linux helpers with freshly initialized [joinable attributes](https://man7.org/linux/man-pages/man3/pthread_attr_setdetachstate.3.html). Destroy the attribute object after creation and join every started helper. If the attributes are unavailable, copy in the caller. If a thread cannot start, the remaining participants finish the same job. Keep the host's defaults intact.

**Verification.** Check the attributes at thread creation and force a partial startup failure. Verify byte counts, output contents and ownership. Run the installed addon on Linux x64 and arm64.

## D042. Check the host toolchain with a known native call.

**Problem.** Installed binaries and version strings alone cannot confirm that the compiler, Node headers and linker can produce an addon that loads in the current Node process. Building a user's project as a diagnostic could run unrelated code.

**Decision.** Only an explicit `blood-js doctor` invocation builds the starter function in a private temporary directory outside Blood package discovery. Use the normal offline release build and host target, load its raw `.node` file and check the result. Use the configured toolchain and never install missing tools. Remove the directory on success and on error.

**Verification.** Run the installed command and exercise an invalid surrounding project, missing tools and missing headers. Check the call result, exit statuses and temporary directory cleanup.

## D043. Resolve compiler paths before staging a build.

**Problem.** A host build forwards a relative `BLOOD_CC` to Blood after moving into a temporary directory. A working compiler path such as `./tools/clang` then fails.

**Decision.** Resolve paths containing a slash from the caller's working directory, just as for `BLOOD_BIN` and `CC`. Keep plain executable names on `PATH` and preserve target-specific compiler overrides.

**Verification.** Run the host diagnostic with a relative wrapper path containing a space, check the wrapper ran, then call the resulting native function.

## D044. Retire loaded Vite addons after a successful rebuild.

**Problem.** Each SSR edit needs a fresh native path. Keeping every build directory until shutdown and leaving its CommonJS modules in Node's cache makes a long development session accumulate stale files and entries.

**Decision.** Track temporary builds by source and Vite environment. Once a replacement compiles, remove the prior loaded build's directory and its two private cache entries. A transform can be evaluated late, so retain builds that have yet to load. Closing the environment releases its remaining files and cache entries. This does not unload native code or revoke functions that callers already hold.

**Verification.** Exercise successive edits around a compilation failure, independent sources, delayed module evaluation and server shutdown. Check the files and module cache separately. Re-run a relocated production bundle.

## D045. Allocate class state only after construction succeeds.

**Problem.** A constructor cannot report invalid input through the ordinary Blood error channel. Trapping instead closes the WebAssembly instance.

**Decision.** A class or external constructor may return its owner directly, return `Result<Owner, str>`, or return the owner with one declared failure type. Match the result before allocating private storage. Report a declared failure as `ERR_BLOOD_RESULT` without attaching a handle. Keep the JavaScript and TypeScript signatures unchanged.

**Verification.** Exercise repeated failure and recovery with a live sibling on Node and WebAssembly. Check malformed declarations, direct native loading, and explicit disposal.

## D046. Return an independent instance from a class member.

**Problem.** A static factory or instance method that returns its own type is rejected as a public record. Re-running the public constructor could repeat side effects or reject a valid factory result.

**Decision.** Recognize owner returns on synchronous members, including recoverable errors. Construct an empty instance with the original class and a private per-environment marker on Node. WebAssembly uses the class prototype directly. Attach only the newly allocated state and use the ordinary disposal and finalization path. External factories return a fresh opaque external. Keep handles and markers private and release constructor references on environment teardown.

**Verification.** Check return types, detached static calls, independent disposal, the original constructor's validation, failed factories, worker isolation and both runtimes.

## D047. Snapshot JavaScript dates in integer milliseconds.

**Problem.** Treating a Date as a record loses its timestamp. Holding the original object also lets a later mutation change a queued operation.

**Decision.** Mark a public `JSDate` wrapper with `@js date` and give it one `milliseconds: i64` field. Check the Date brand and read the timestamp on the calling thread. Preserve the signed value in records, optional fields, lists and callback frames. Return a fresh Date. Invalid arguments fail before execution. Reject outputs beyond the inclusive JavaScript Date range of ±8,640,000,000,000,000 milliseconds with `ERR_BLOOD_RESULT`.

**Verification.** Exercise native and WebAssembly calls, TypeScript, both limits, pre-epoch timestamps, invalid dates, other realms, forged receivers, nested data and mutation after queueing.

## D048. Opt in to named enum objects.

**Problem.** A fieldless Blood enum produces a TypeScript union but no JavaScript value. Consumers repeat string literals, and an integer protocol has no checked enum representation.

**Decision.** Expose `@js enum` as a frozen object of variant names. With `@js enum number` use the zero-based declaration order as the value. Check every input against the declared choices, including list elements. Unmarked enums keep their existing types and exports. Reject payloads, conflicts and unsupported settings before invoking a compiler. Check the enum contract when loading and combining native packages.

**Verification.** Exercise raw Node, both loaders, source imports, TypeScript and WebAssembly. Check live enum values, invalid ordinals, nested uses and collected builds. Ensure packages without enum exports retain their existing format.

## D049. Allow worker calls on static methods without class state.

**Problem.** A static method can perform the same computation as a free function. The binding used to require a duplicate top-level function to return a Promise.

**Decision.** Let a static method that takes and returns ordinary binding values use the existing worker, task or awaited callback paths. The CLI and build API use the qualified JavaScript name after aliasing. Keep constructors, factories that allocate owner state, properties and instance methods synchronous. An external handle follows the same rule. Never transfer a thread-local Blood box to another thread.

**Verification.** Check release addons, type declarations, direct imports, callbacks, cancellation and errors. Check that the same method stays synchronous without selection and reject unsupported worker selections before building.

## D050. Accept JavaScript values directly for disjoint enum variants.

**Problem.** An API that takes a string or a number currently needs an object with a separate tag at every call site. A plain JavaScript union already carries the distinction.

**Decision.** Opt in with `/// @js union` on a data enum. Choose exactly one variant by JavaScript type before reading any fields. A fieldless variant represents `null`. Only one variant may consume each type, including the object type. Reject ambiguous declarations and keep ordinary tagged enums unchanged. Reuse the existing Blood enum conversion, result storage and list encoding.

**Verification.** Exercise mixed arguments and results, nested records and lists, invalid inputs, worker snapshots and strict TypeScript. Compare the raw addon, package loaders, source imports, WebAssembly and Chrome. Check that selecting a branch never reads a separate tag.

## D051. Accept nullable records, tuples and enums.

**Problem.** A function returning an optional record or accepting a nullable enum needs a hand-written wrapper even though the binding can already transfer the value and distinguish `null`.

**Decision.** Map a structured `Option<T>` to the same two cases as a disjoint union, using the built-in Blood `.None` and `.Some` constructors. Only read the payload when present. Keep fields required and use explicit `null` for absence. Keep untagged unions explicit about nullability with their own empty variant.

**Verification.** Check nested options in arrays, records and tuples, optional string and number enums, worker snapshots and strict TypeScript. Exercise both runtimes and refuse missing fields, ambiguous cases and out-of-range payloads.

## D052. Keep a portable class exclusive during a worker call.

**Problem.** A worker cannot use a thread-pinned Blood box. Releasing the receiver while a job is queued would race the worker, even if JavaScript has already cancelled the Promise.

**Decision.** An explicit `@js portable` or `@js external portable` selects `std.hot.box_new_shared` for native storage. Blood checks `std.Portable`. Keep the existing pinned storage for all other classes. Constructors and accessors stay synchronous. Reserve a receiver before reading method arguments and release it once the native job finishes, including on validation failure, abort or environment shutdown. Defer finalization while reserved. After a trap, save the error and retire the box on the worker that took it. Use a per-call reference for a new factory receiver and release any returned state that never reaches JavaScript. This extends D049 for opted-in classes only.

**Verification.** Exercise held callbacks, overlap, separate instances, abort, failed conversions, declared errors, traps, independent factories, externals, GC and worker termination. Check TypeScript and source imports. Verify that unmarked classes cannot cross threads.

## D053. Bind string maps to plain objects and sets to Set.

**Problem.** A Blood function that takes or returns a keyed collection needs an array of pairs and a conversion loop on both sides of the call.

**Decision.** Map `Map<str, T>` and `std.BTreeMap<str, T>` to a plain object, and `Set<T>` and `std.BTreeSet<T>` to a JavaScript `Set`. Reuse the private list encoding and store each key before its value. Read own enumerable string keys once. Define result properties directly so `__proto__` stays data. Refuse any other object, including a `Map` behind a Proxy, because reading it by key would lose its contents. Require `str` keys since an object has no other kind. Limit set items to values that JavaScript compares by value. Count a tree as two nested levels to match the compiler's own limit. Leave out `std.OrderedMap`, which repeats `Map` for this purpose, and `std.SecureMap`, whose random seed needs a capability the bridge does not hold.

**Verification.** Exercise both runtimes with special keys, other realms, Proxies, accessors, 20,000 entries and the deepest accepted types. Check nested values, worker snapshots, references, classes, unions and strict TypeScript. Repeat failed conversions and compare memory with an existing binding.

## D054. Export a marked constant as a read-only value.

**Problem.** A default or limit defined in Blood needs a getter call from JavaScript or a second copy that can drift from the first.

**Decision.** `/// @js const` above a `pub const` exports its value under the same name or an alias. Leave unmarked constants out so that existing packages keep their export lists. Compile each constant as a zero-argument binding and call it once per environment when the addon loads. Blood evaluates derived values and the existing result conversions apply. Define an enumerable, read-only property. Accept scalars, `str` and fieldless enums. Refuse arrays and records because every importer would share one mutable object. List the names in the package manifest so that loaders and combined packages can tell a constant from a function.

**Verification.** Read each supported type in Node and WebAssembly, including 64-bit limits and text with an embedded NUL. Check loaders, source imports, Vite, a worker, combined packages, changed manifests, conflicting names and strict TypeScript.

## D055. Make an instance its own iterator.

**Problem.** Reading a sequence from Blood state needs a hand-written loop around a method that returns null at the end. It does not work with `for...of`, spread or streams.

**Decision.** `/// @js iterator` marks a class method that takes only its receiver and returns `Option<T>`. Expose it as `next`, the name that Blood's own `std.Iter` uses, and let `.None` end the iteration. A class holds one position, so the instance is its own iterator like a JavaScript generator. Inherit from `Iterator.prototype` for a synchronous method. For a worker method define only `Symbol.asyncIterator`, because disposal inherited from the async prototype would leave the Blood state open. Define no `return()`, so that leaving a loop keeps the instance usable. Ignore the argument that `yield*` passes to a synchronous `next()`. Refuse external values, aliases, extra parameters and other methods with the name of an inherited helper.

**Verification.** Loop, spread, delegate and destructure in Node, WebAssembly and Chrome. Check falsy items, early exits, declared errors, traps, disposal, overlapping worker steps, cancellation, Node streams, garbage collection during a loop and strict TypeScript with and without the helper library. Compare memory across millions of steps.

## D056. Return an instance of any class in the file.

**Problem.** Only a class's own members can return its instances. A parser, a search or a cursor that creates another class has to pass its data through JavaScript to reach the right constructor.

**Decision.** Accept a class as the whole result of a function or method, alone or inside `Option` and `Result`. Make it a result type instead of a flag on the member, so constructors, factories, other classes and iterators share one path. Return zero, which is never a valid handle, for a missing instance. Keep the constructors of each Node environment in one private array in its instance data, because a free function or a finished worker call has no class data of its own. This array replaces the marker per class from D046 and the receiver that D052 created before each worker call. The call owns new state until an instance takes it, and drops it after a failed conversion, an abort or environment shutdown. A worker can return only portable classes. Refuse a class inside a record, collection, callback or property.

**Verification.** Check functions, methods, iterators, callbacks, generics and externals in Node, WebAssembly and Chrome. Exercise missing values, declared errors, traps, aborts, several threads and addons, garbage collection and strict TypeScript. Compare the memory of thousands of collected, failed and aborted results with a control that keeps them.

## D057. Lend instances to a call.

**Problem.** A method cannot compare two instances, and a function cannot read one. Callers have to copy the state through JavaScript, which private fields prevent.

**Decision.** Accept a class as a whole parameter, or an `Option` of a class that only reads it. Follow Blood's own rule that a parameter borrows unless it says `mut`. A receiver and an argument use the same path. Each call lists the instances it uses, keeps them busy until it ends, and releases them after any failed conversion. A Blood box lends its state to one caller, so take a repeated instance once and show that state to each parameter that reads it. Refuse a repeated instance if any parameter changes it. Check the type tag of each argument before the call. Report a wrong value as an argument error, not as a receiver error. A trap closes every instance of the call, because Blood has moved their state out of the boxes and cannot return it. Blood does not free that state. A worker can use only portable classes. Refuse `move`, and keep instances away from mutable slices.

**Verification.** Check receivers, arguments, constructors, missing values and externals in Node, Bun, WebAssembly and Chrome. Pass one instance in every position. Exercise wrong values, disposal, getters and callbacks that reenter, declared errors, traps, overlapping workers, aborts, garbage collection and strict TypeScript. Compare the time of ordinary method calls with the previous build, and the memory of each path with a control that keeps its instances.

## D058. Let Blood keep a constructor to itself.

**Problem.** A cursor, a session or a parsed document only makes sense as the result of another call. Every exported class still needs a public constructor, so JavaScript can create one that means nothing.

**Decision.** `/// @js class` on a struct exports it as a class without `Type.new`. Require the marker, because the same struct without it is a plain record whose fields cross the boundary. `portable` and `external` already declare a class, so they need no second marker. Refuse a class that no public function returns. Keep the exported name, so `instanceof`, static methods and TypeScript work as for any other class. Construction throws one coded error, and the declarations mark the constructor as private. List the classes of a module explicitly, because one without a constructor can also have no members.

**Verification.** Check functions, methods, iterators, workers, externals and classes without members in Node, WebAssembly and Chrome. Call, construct, subclass and reflect on the class. Compile a strict TypeScript consumer and check the source errors.

## D059. Let JavaScript leave out values that have a default.

**Problem.** Blood allows a default on a parameter and on a struct field, but the binding refused both. An options object needed every field at each call, and a JavaScript wrapper repeated the defaults that Blood already declared.

**Decision.** Treat a missing argument, a missing property and `undefined` as left out, as JavaScript does for its own defaults. Keep `null` as a value, so D003 still applies to an `Option<T>` without a default. Let Blood evaluate the defaults. The bridge builds a record from its required fields and then replaces each default that JavaScript passed. It calls the function without its last argument if that one is missing. Blood can only leave out arguments from the end, so the bridge repeats the default of an earlier parameter with the names of the file qualified. Refuse an inherited property, because counting it as missing would lose the caller's value. Refuse a default on a callback, a mutable slice, an opaque value and an instance other than `.None`. Keep enum payloads complete, because Blood builds a variant in one expression. Results have every field, so declare a second type with the prefix `$`, which no Blood name can contain, if arguments use the same struct.

**Verification.** Call functions, methods, constructors, externals and generics in Node, Bun, WebAssembly and Chrome with values left out from the end and from the middle. Check records in records, lists, maps and unions, borrowed and moved buffers, both branches of a failure, workers with a signal, and a constant from another file. Compile a strict TypeScript consumer with and without exact optional properties. Compare the time of calls without defaults with the previous build.

## D060. Carry the documentation of types into the declarations.

**Problem.** The declarations contained the documentation of functions, methods and constants, but not of classes, structs, fields, enums and variants. An editor showed an options object without a word about its settings.

**Decision.** Copy the documentation lines of each exported type and its members. Keep them in a separate map of the parsed module, because the browser package embeds the shape of every type. Put each comment on its own line, since TypeScript ignores one that follows a brace. It also shows nothing for one member of a union, so list the documented variants in the comment of the enum, with the value that JavaScript uses. Escape a tag in this list, because it would apply to the whole type. Put generated notes in front of the first tag, which would otherwise absorb them.

**Verification.** Ask the TypeScript language service for the text and the tags of each declaration, as an editor does. Cover native and WebAssembly declarations. Check that the JavaScript files contain no documentation and that a type without documentation keeps its short form.

## D061. Name the variant of a failure in the error.

**Problem.** Every declared failure reached JavaScript with the same code, `ERR_BLOOD_RESULT`. A caller had to compare messages to tell an empty order from a missing item, and the data of the variant only existed as text.

**Decision.** `/// @js error` above a public enum makes the thrown error carry the name of the variant as `code` and its data as `value`. A tagged union already crosses the boundary in this form, so the error reuses its conversions. Keep `Show` as the source of the message. Require the marker, because existing code can check for `ERR_BLOOD_RESULT`. Accept a public type in `Result<T, E>` as well as in `fails`, with or without the marker. Throw a plain `Error` instead of a generated class, since a code also matches across two copies of a package and `instanceof` does not. Refuse the enum as a parameter, a field or an ordinary result, where the same name would have to mean plain data. Declare it in TypeScript as an `Error` with one member per variant, and name it in the `@throws` tag of each function, because a signature cannot.

**Verification.** Fail from functions, methods, getters, constructors, static methods, iterators and generics with each kind of result in Node and WebAssembly. Carry text, bytes, records, nested arrays, maps, missing values, dates and JavaScript values. Run the example in Bun and Chrome. Check rejected workers, scheduler tasks and awaited callbacks, data that JavaScript cannot represent, the general code without the marker, and a strict TypeScript consumer. Compare memory across thousands of failures that carry 1 MiB each.

## D062. Choose the JavaScript name of types, fields and variants.

**Problem.** Only functions, methods and constants could have another name in JavaScript. A field such as `max_age` reached JavaScript as written, and an enum could not stand for the strings that an existing API uses, such as `text/html`.

**Decision.** `/// @js name=` above a public struct, enum, field or variant sets the name that JavaScript sees. Resolve it in the parser, and keep the name from Blood only where the two differ. The bridge is the one part that writes Blood code, so it alone asks for the names of the source. The adapter, the browser runtime, the messages and the declarations need no translation at run time. Keep the keys of an exported enum object, since `Scope.Private` has to stay an identifier when its value becomes `private`. Accept the punctuation of header names, media types and event names in a field or a variant. Exclude quotes, backslashes, spaces and percent signs, which have a meaning in the generated C code or in a message. Refuse two types, fields or variants with one name. Also refuse a name that nothing can show: on a type that no export uses, on a variant of a numeric enum or of an untagged union, and on a wrapper such as `JSDate`.

**Verification.** Use the same module in Node and WebAssembly with renamed records, nested and optional fields, tagged variants and their fields, sets and maps of enums, errors, defaults, classes, iterators, externals and workers. Swap two field names, and use a hyphen, a slash, a keyword and letters outside ASCII. Check the messages, the editor documentation, a strict TypeScript consumer and the source line of each refusal. Collect a package for several targets, since its manifest lists the value of every exported variant, and refuse a manifest with a changed value. Run the example in Bun and Chrome. Compare the generated code of all existing examples with the code from before the change.

## D063. Choose the numbers of an enum.

**Problem.** `@js enum number` always counted from zero. An enum could not stand for numbers that another system defines, such as HTTP status codes or exit codes.

**Decision.** `/// @js value=200` above a variant sets its number, and the variants after it count on from there, as in TypeScript and Rust. The setting is a comment because Blood has no syntax for the number of a variant. Blood keeps receiving the position, so only the adapter and the browser runtime know the numbers. Accept every safe integer, which a double in the adapter holds exactly. Refuse two variants with one number, since an argument could not tell them apart. Look up every numeric enum in the same way, including those that count from zero, so that Node and WebAssembly report a wrong number with the same message. A packed manifest can now hold any whole number, so leave it to the comparison of the generated files to find a changed one.

**Verification.** Use negative, hexadecimal, counted and the largest safe numbers in Node and WebAssembly. Pass them as arguments, defaults, missing values, arrays, sets, union members, payloads, errors, constants and the values of an iterator and a worker. Reject neighbouring numbers, fractions, NaN and other types with the same messages in both runtimes. Check a strict TypeScript consumer, a package for several targets, a changed manifest and the source line of each refusal. Run the example in Bun and Chrome.

## D064. Convert a file to camelCase on request.

**Problem.** Blood code uses snake_case and JavaScript code uses camelCase. D062 can rename each field and function, but a file with many of them needs a line above every one. Parameters have no place for such a line.

**Decision.** `/// @js camelCase` above the namespace converts the names of functions, methods, accessors, parameters, constants and fields. Keep it out of the build options, since the command line, the Vite plugin and the import hook would each need the same value. Keep the names as written without the line, because a changed default would break every existing import. Skip a name with a capital letter, which marks a constant or a deliberate spelling. Leave types and variants alone: Blood already writes them in PascalCase, and a variant is a value that other systems can depend on. Let an explicit `name=` win. Check the converted names for duplicates in the same places as the written ones.

**Verification.** Use one module in Node and WebAssembly with free functions, generics, callbacks, constants, records with defaults, payloads, errors, constructors, static methods, accessors, iterators and externals. Check argument names in messages, a worker call, the editor documentation and a strict TypeScript consumer. Parse the example without the line to confirm that nothing changes. Check underscores at either end, digits and the source line of each refusal. Run the example in Bun and Chrome.

## D065. Pass every value through a callback.

**Problem.** A callback could only take and return scalars, text, bytes, dates and JavaScript values. A progress report with four fields needed four arguments, and a reply with two parts needed a second callback or a text format of its own.

**Decision.** Accept the same types as an exported function. A Blood closure reaches the host through one foreign function with a fixed signature, so a value with several parts crosses it in the encoding that arrays of records already use. Keep the direct path for scalars, text and numeric slices, which needs no encoding. Blood supplies the arguments, so they have every field. JavaScript supplies the reply, so it can leave out a default. Parentheses list the arguments, as in Blood, and a tuple in a second pair is one argument. Refuse an instance, because the callback could dispose of it or keep it while Blood still uses its state. Name the foreign function after the types of the callback, with the length in front of each public name, so that two callbacks share one only if their types are equal.

**Verification.** Send each kind of value from JavaScript to Blood, into a callback, back and out again in Node and WebAssembly. Leave out defaults, keep the identity of JavaScript values, and use getters that throw, abort their own call or start another one. Repeat with workers and awaited replies. Corrupt valid values at random and compare the code, the named part and the result of both runtimes. Compare the generated code of all existing examples with the code from before the change. Compile a strict TypeScript consumer, and compile the separate import file of the Windows build. Measure the memory of large, wrong and aborted replies. Run the example in Bun and Chrome.

## D066. Store the instances of a class together.

**Problem.** Blood lists every box of a process in one table with room for 65,535, and a WebAssembly module has room for 1,023. An instance kept its box until JavaScript disposed of it or collected it. A parser that returned an instance for each token ended in a trap, which also closed the WebAssembly module. So did a loop that kept nothing, because garbage collection runs later.

**Decision.** Open one box per class in each JavaScript environment. It has a slot for the state of every instance, and the instance remembers the number of its slot. This replaces the box per instance from D008 and D052. Open the box only to move a state in or out, because a trap in between would lose all of them. Allocate while it is closed, since Blood traps when memory runs out. A trap therefore still closes only the instances of its call, as in D057. Pass the boxes that a call needs as its first arguments, and close them with the environment. A portable class has a shared box, so a thread waits while another one moves a state. Give each type of box a constant key. Without one, Blood can hash the type again at each access, depending on how it splits a module into object files.

**Verification.** Keep 70,000 instances and externals at once in Node and WebAssembly, and create as many that nothing collects in time. Dispose of every third one, reuse its slot and compare every state. Trap among thousands of instances, create and close them inside a callback, and run workers while JavaScript uses the same class. End threads that opened more boxes than Blood has room for. Compare the time of a call in modules with 3, 12 and 30 classes, and the memory of repeated rounds, with the previous build. Link both Windows targets.

## D067. Return instances inside other values.

**Problem.** A function could return one instance, but not a list of them. A parser had to return one token per call, or records that JavaScript could only read.

**Decision.** Accept a class at any depth of a result: in arrays, records, tuples, maps, options and enums. Keep an instance as a parameter of its own, because Blood borrows its arguments and a collection would have to own the states. A callback and a property still cannot use one, as in D065 and D056. A field of a record or a payload holds its handle directly. Inside a collection, the encoded bytes only tell whether an instance is present, and the handles arrive in a second table with the class and the store of each one. The host therefore knows every handle before it reads a byte. If the call was aborted or a later part cannot become a JavaScript value, the host returns the states that no object took. Move each state out of its collection while encoding, since a copy would share what it owns. Refuse a record in a parameter if it contains an instance, and name the class.

**Verification.** Return every kind of container in Node and WebAssembly, and compare both with one list of expected values. Return 70,000 instances in one array. Change and dispose of single instances, and read the others. Abort workers, throw from callbacks, end threads that wait for a result, and compare the memory of repeated rounds. Use renamed classes, externals, unions, generics and asynchronous iterators. Compile a strict TypeScript consumer. Compare the generated code of all existing examples with the code from before the change. Run the example in Bun and Chrome. Link both Windows targets.

## D068. Give the instance back from a method.

**Problem.** A method that returns nothing gave JavaScript `undefined`, so a builder needed a statement for each call. Blood cannot return the receiver itself, because a method only borrows it.

**Decision.** `/// @js this` on a class method that returns nothing makes it return the object that JavaScript called it on. Require the marker, because existing code can depend on `undefined`. Leave Blood out of it, since the adapter and the browser runtime already know the receiver. A worker call keeps the object in the table that holds the JavaScript values of a call, because the state in Blood does not keep its JavaScript object alive. Declare the result as `this` in TypeScript, so that a subclass keeps its own type. Refuse the marker on a constructor, a static method, a property, an iterator, an external and a method with a result.

**Verification.** Chain methods with defaults, callbacks, other instances and declared failures in Node and WebAssembly. Compare the identity of each result, also in a subclass. Resolve worker calls after garbage collection while nothing else refers to the instance. Abort a call, reject one and await a callback. Compile a strict TypeScript consumer, and check the source line of each refusal. Run the example in Bun and Chrome.

## D069. Take a TypeScript type from the source.

**Problem.** The declarations follow the Blood types, which can say less than the author knows. A `JSValue` is `unknown`, so a function that returns one of its arguments loses the type. The arguments of a callback have no names. A `str` cannot say which texts it expects.

**Decision.** Accept TypeScript after the four words that JSDoc uses: `/// @js template`, `/// @js param` and `/// @js returns` above a function, and `/// @js type` above a field. Each line replaces one type. Names, optional parameters, the signal and the `Promise` stay generated, so they follow the code and the async selections of a build. One line for the whole signature would have to repeat them. Keep `@js` in front, because an ordinary `@param {number}` is documentation. Leave the checks at run time alone. The builder has no TypeScript compiler, so it only verifies that brackets and quotes match, and refuses comments and separators that would end the declaration early. Refuse a line for a missing parameter, and type parameters where TypeScript allows none.

**Verification.** Compile a strict TypeScript consumer of the Node and WebAssembly declarations. Infer a type parameter, narrow with a type predicate, use a conditional type and misuse each refined type. Call the same functions in both runtimes, and confirm that they check only the Blood types. Cover defaults, payloads, properties, iterators, worker calls and the source line of each refusal. Compare the declarations of all existing examples with those from before the change.

## D070. Accept reserved words where JavaScript does.

**Problem.** The builder refused the reserved words of JavaScript for every name in the source. JavaScript only forbids them where a name is declared, so a field called `default` or a method called `delete` had no reason to fail. Blood has other keywords, such as `match` and `loop`, and writes `r#match` to use one as a name. The builder could not read that at all.

**Decision.** Refuse a reserved word only for a function, a constant and a parameter, because the loaders and the declarations have to declare those. Accept it for a field, a variant, a method and the `name=` of a method. Keep `r#` in the names that the bridge writes, and remove it from everything that JavaScript sees: properties, strings, tags, codes, messages, declarations and the keys of an exported enum. `r#size` and `size` are the same name in Blood, so the prefix never changes a result. Continue to refuse `then` for a function and a method, since `await` would call it, and `__proto__` everywhere. Refuse `r#` in front of a public type, because a type also names a class, its helpers and its entry in the declarations.

**Verification.** Use keywords of both languages for fields, variants, payloads, defaults, parameters, functions, static methods, properties, iterators and worker calls in Node and WebAssembly. Cover string, numeric and exported enums, unions, errors and the paths in messages. Compile a strict TypeScript consumer, and check that the declarations keep the documentation and contain no `r#`. Check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Run the example in Bun and Chrome.

## D071. Pass values that contain their own type.

**Problem.** The builder refused a type that contains itself, even in a vector. Syntax trees, menus, folders and comment threads all need one. An author had to flatten the tree into a list with the number of each parent, or send JSON and lose the types.

**Decision.** Accept such a type wherever another record or enum is accepted. Each use of it crosses as one encoded value, as a collection does, because the arguments of a call cannot list a tree without a fixed size. Generate two Blood functions for each type, which call themselves, and one layout for the host, which refers to itself. Refuse a type without an end. Blood compiles it, but no program can build a value of it.

Stop at 512 levels, where each object and array around a value is one. Blood recurses through them, so an object that contains itself must not use up the stack. Count objects instead of uses of the type, because the stack grows with the objects of every type alike. Blood counts the same levels when it writes a result, and the host reports the error at the place where Blood stopped. The C functions do not recurse. V8 ends the process if it collects garbage while native code is far beyond the end of the JavaScript stack, so they keep the open objects in a list on the heap, and one path for the messages of all levels. Decode each variant of an enum in a function of its own. In a single one, every level of a large syntax tree needs stack space for all variants, and a WebAssembly module ran out of it after 220 levels. One case remains. An expression with 512 levels does not fit into the 192 KB that are left at the end of the JavaScript stack of a worker thread, and 480 levels do.

**Verification.** Echo records, enums, unions, and types that contain each other, through vectors, maps, options and tuples in Node and WebAssembly. Mix in defaults, renamed fields, typed arrays, dates, JavaScript values, references and instances. Use them in callbacks, errors, properties, iterators, generics and worker calls. Compare the greatest depth of seven shapes in both directions with the expected number, and go one level further. Pass objects that contain themselves, throw from a getter and abort workers, then compare the memory of repeated rounds. Call the deepest values at the very end of the JavaScript stack, in release and debug builds, and compare the time to read and write lists. Compile a strict TypeScript consumer, and check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Run the example in Bun and Chrome. Link both Windows targets.

## D072. Put the tag of an enum beside its fields.

**Problem.** An enum with data arrives as `{ tag, value }`. Most TypeScript code keeps both parts in one object, with the tag in a property such as `type` or `kind`. An author had to convert every value in JavaScript, or declare one record with the fields of all variants and lose the checks.

**Decision.** `/// @js tag=type` above an enum names the property, and moves the named fields of each variant beside it. Keep `{ tag, value }` as the default, because existing code depends on it. One setting is enough. An author who wants an inner object can name it, as in `Text { data: Body }`. Data in parentheses has no names, so leave it in `value` instead of inventing some. If a variant uses `value`, refuse this property on a variant without data. Ignore other properties, as in a record. Refuse a field with the same name as the tag, also if the field was renamed. Refuse the setting on an enum without data, which is text in JavaScript, and on an error, which has its `code`. Blood sees no difference, so only the adapter, the browser runtime and the declarations change. The object is one level of a [tree](usage.md#pass-a-tree).

**Verification.** Echo variants with names, in parentheses and without data, as arguments and results, in options, unions, vectors, maps and tuples, in Node and WebAssembly. Put dates, sets, JavaScript values and instances into the fields. Use the enums in callbacks, errors, properties, iterators and worker calls. Check the path in each message, the order of the properties and the greatest depth. Compile a strict TypeScript consumer that narrows every variant, and check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Run the example in Bun and Chrome.

## D073. Convert the variants of an enum to another spelling.

**Problem.** Blood writes variants as `NotFound`. JavaScript expects `not-found`, `notFound` or `NOT_FOUND`, depending on the API. An author could only rename one variant at a time, so a long enum needed a line above each.

**Decision.** `/// @js case=kebab-case` above an enum converts all of its variants. Name each spelling in its own style, so that the setting shows the result. Support the six that JavaScript APIs use. Leave out PascalCase, because Blood already writes variants that way. Start a new word at a capital letter after a lowercase letter or a digit, and keep an abbreviation together, as in `http-error` for `HTTPError`. Keep a number with the word in front of it, as in `utf8`. An explicit `name=` wins, which covers any exception. The conversion changes strings, tags and error codes. An exported enum keeps its keys from Blood, as it does for a single renamed variant. Refuse the setting on a union and on an enum of numbers, where JavaScript never sees a variant name. Refuse two variants that become equal. `@js camelCase` above the namespace still leaves variants alone.

**Verification.** Convert names with abbreviations, numbers, underscores and keywords to each spelling in Node and WebAssembly, and echo them in both directions. Refuse the name from Blood. Use the setting on string, tagged and exported enums and on errors. Compile a strict TypeScript consumer, and check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Run the example in Bun and Chrome.

## D074. Check a number against the rule of its type.

**Problem.** Blood can limit a number in its type, as in `type Port = u16 where self >= 1024`. The builder refused these types, so an author had to accept any number, repeat the rule in the function and choose an error for it.

**Decision.** Accept such a type wherever the host reads a single number or `bool`. Blood decides whether a value is valid, since a rule can use any operator and call functions of the module. The builder exports one function for each rule, and the host calls it on the JavaScript thread right after it read the number. The caller therefore gets a `RangeError` with the rule and the exact path, as for a number that is too large, and the function never starts. Only values from JavaScript need this. The bridge then builds the Blood type, which repeats the check, because Blood has no way to skip it.

Read these numbers with functions of their own, so that lists of ordinary numbers stay as fast. Pass a `Vec` of them as an ordinary array. A typed array crosses as one block of memory, so no single number would reach the check. Declare each type as an alias of `number`, `bigint` or `boolean`, and put the rule into its comment. A branded type would force every caller to cast. Refuse a rule on a `str`, a vector or another such type. Blood can only test those by building the value, which traps, and a trap ends a WebAssembly instance.

**Verification.** Echo valid and invalid values of all eleven base types as arguments, options and arrays in Node and WebAssembly. Check the path in records, enums, unions, maps, sets, tuples, trees, generics, properties, constructors and the results of callbacks. Trap inside a rule in a call, in a callback and on a worker, and close an instance while the host reads an argument. Load a WebAssembly file without the rule. Parse rules over several lines, with comments, calls and blocks. Compile a strict TypeScript consumer, and check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change, and the time to read lists. Run the example in Bun and Chrome. Link both Windows targets.

## D075. Leave the box in Blood.

**Problem.** Blood recommends `Box<T>` for a struct that contains itself and for the large parts of an enum. The builder refused it. An author needed a second type without the boxes, and code to convert between the two.

**Decision.** Accept `Box<T>` wherever a parameter, a result or a field can have `T`, and show JavaScript only the `T`. Where Blood keeps a value is no part of an API. The bridge puts an argument into its box and opens the box of a result, so the adapter, the browser runtime and the declarations never learn about it. Read a result through a view of the box, which copies nothing. Move it out only if it contains instances, because Blood has to give those away. A box is no level of a tree, since JavaScript has no object for it. A callback encodes a value in a box like one with several parts, so its foreign function needs no new form. Refuse a box directly around an instance. JavaScript holds a handle for the state, and the box would be thrown away.

**Verification.** Pass 19 types in a box, in two boxes, in an optional box, in a box around an option and in an array of boxes, as arguments, results and fields in Node and WebAssembly. Use boxes in trees, flat enums, unions, defaults, generics, errors, callbacks, properties, iterators and worker calls. Return instances inside them. Compare the greatest depth in both directions, pass an object that contains itself, and compare the memory of repeated rounds. Compile a strict TypeScript consumer, and check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Run the example in Bun and Chrome.

## D076. Use types from other files of the project.

**Problem.** The builder read only the entry, so each type of a public function had to be declared there. A project usually keeps its records in a file or a package of their own. Its author had to copy them into the entry, together with code to convert between the two.

**Decision.** Look up a name that the entry does not declare in the other sources of the project. Use the rules of Blood: a short name belongs to the namespace of the file that contains it, and any other type needs its full name. Read the `members` of the workspace and the `src` and `unloaded` of each package from the manifests, because the declarations must work without a compiler. Blood still checks everything in a build. Open these files only when such a name appears, so a broken sibling cannot stop an entry that does not use it.

The entry remains the only source of functions, classes and constants. That keeps one place where an author decides what JavaScript can call. A type brings its own `@js` lines and documentation, and an error names the file that contains the mistake. JavaScript sees the last part of a name. Refuse two types that would share it, instead of choosing a longer name that changes with the next import. Refuse a private field in another namespace, because the bridge could not read it there either.

The bridge needs a `Dep` for every package whose types it names, also for one that the entry only reaches through another package. Take the texts of all files from one read, so that the declarations and the compiled code cannot come from two versions of a file.

**Verification.** Pass records, trees, dates, flat enums, numbers with rules, exported enums and errors from sibling files, other namespaces and an indirect package in Node and WebAssembly. Use them in generics, callbacks, constants and defaults, and keep the struct of a class in another file. Generate the declarations without a compiler and compare them with those of the build. Follow `members` with one level and with every level, a `src` folder and unloaded files. Check the file and line of each refusal, and edit another file while `types --watch` runs. Compare the generated code of all existing examples with the code from before the change.

## D077. Provide the services that a function needs.

**Problem.** A public function could only compute. Blood reaches files, the clock, random bytes and sockets through services, which a function names in `needs`. The builder refused all of them except `std.tasks.Tasks`. An author could not provide the ones of the system either, because Blood only allows that in a program and in an exported C function.

**Decision.** Provide each service of `std.sys.Host` around the call, with the layer that a Blood program gets. `needs` already states what a function may reach, so it is the opt-in, and no `@js` line is necessary. Request the capability of each service for a file on its own. A package has to declare it, because its manifest decides what its code may do.

Leave out `std.sys.Signals`, since the signal handlers of the process belong to Node. Refuse every other service at its name in the source. The builder cannot know which layer the author wants, and the function can provide that one itself, also on top of the services of the system. WebAssembly has no layers for the system, so refuse such a function there before the compiler starts. Keep a call synchronous unless the author writes `@js async`, as for any other function.

**Verification.** Read and write files, compare the clock with the one of Node, set a variable in Node and read it in Blood, draw random bytes, copy the standard input of a child process, run a program, send 20 requests to a server of Node at once and resolve a name. Use services in generics, defaults, callbacks, parallel tasks, constructors, methods, properties and iterators, and below a service of the author. Fail in a synchronous call, a worker, a callback, a constructor and a program that does not exist. Build one function for each service, which checks every layer and capability. Check a project without the capability and the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Link both Windows targets.

## D078. Give the errors of the system the codes of Node.

**Problem.** A function that uses the services from D077 mostly fails because of the system. Each of these failures had the code `ERR_BLOOD_RESULT`, so JavaScript had to search the message to find out whether a file was missing. Messages differ between systems.

**Decision.** Give `std.sys.IoError`, `std.sys.DnsError` and `std.os.Errno` the `code` that Node uses for the same failure, and add the `path` or the `hostname`. Programs already check these codes, and TypeScript has a type for them. Let Blood name a number, because the numbers depend on the system. The bridge only names the kinds that Blood keeps without one. Use `ERR_BLOOD_RESULT` for a failure that Blood cannot name, instead of a guess.

Leave out `errno` and `syscall`. Blood does not report which call failed, and Node has numbers of its own on Windows. Keep the message of Blood, but use the text of an `Errno` instead of its `Show`, which only prints the number. An author who prefers other codes can convert the failure into an enum with `@js error`.

**Verification.** Fail with every kind of each error in Node and WebAssembly, and compare all properties. Check the names of several numbers against `util.getSystemErrorName`. Open missing files and a folder, and resolve an invalid name, in synchronous calls, workers, callbacks and constructors. Compare the generated code of all existing examples with the code from before the change. Link both Windows targets.

## D079. Fail with one of several types.

**Problem.** The `fails` clause of a Blood function can name several types. Functions of the library often have two, such as `std.sys.IoError` and `Malformed` for a text file. The builder accepted only one, so an author had to declare an enum and convert each error by hand.

**Decision.** Accept any number of types. Each error arrives in the form that its type has on its own. An enum with `@js error` has its code and data, an error of the system has the code of Node, and any other type has the general code.

Blood has no pattern for a type as a whole. It binds a caught error to a name only if no other type is left. The bridge therefore takes an error apart by its fields, builds it again and puts it into an enum that states the type. Read the names of the fields from the source, and skip their types, because an error can contain data that JavaScript never sees. Keep a list of the common errors of the library, since the declarations must work without a compiler. The last type can stay closed, so accept one with private fields or from an unknown package. Refuse a second one and name both.

Write a message for `std.DivByZero` and `std.sys.Nonzero`. Blood has no text for them, and the library uses them next to `std.Overflow` and `std.sys.IoError`.

**Verification.** Fail with each of eight types in one clause, with and without a default argument, in Node and WebAssembly. Repeat every test of an error with three more types in each clause. They cover all kinds of results, constructors, methods, properties, iterators and worker calls. Take every known error of the library apart in a build. Check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Link both Windows targets.

## D080. Export the functions of a type on an object.

**Problem.** Blood programs declare functions under the name of a type, as in `Color.parse`. The builder only accepted them for a class. One such function on a plain struct or an enum stopped the build, so an author had to rename it or move the type out of the entry. Addons with many functions also had no way to group them.

**Decision.** Export an object with the name of the type, and put its functions there. JavaScript already has this form in `Number.parseFloat` and `Date.parse`, and TypeScript lets a type and a constant share a name. The value itself stays an ordinary object, a string or a number, so a function takes it as an argument and not as a receiver.

Treat such a function like a free one in every other way. It can run on a worker, take a mutable slice or a moved vector, and have type arguments. A struct becomes a class if it has a constructor or the marker, as before, and an enum with a function called `new` does not.

Add the functions of an enum with `@js enum` to the object that has its variants. Keep them out of `Object.keys` and `Object.values`, because programs loop over the variants. This object stays frozen. The other objects are as open as the exports of the addon, so a test can replace a function. The manifest lists the functions of each object, and the loader checks them.

**Verification.** Call functions of records, unions, enums, errors, types with a rule, an empty struct and a struct from another file, in Node and WebAssembly. Use defaults, generics, failures, callbacks, instances, mutable and moved buffers, and a worker. Import the objects through every loader, a source import and a combined package. Refuse a changed manifest. Check name conflicts, the source line of each refusal and TypeScript. Compare the generated code of all existing examples with the code from before the change. Link both Windows targets.

## D081. Evaluate a default in the namespace of its function.

**Problem.** The bridge has a namespace of its own. D059 therefore repeated the default of an earlier parameter there, with the names of the file qualified. A private constant stayed out of reach, so the build told the author to make it public. Finding the names in a text also went wrong for the type parameters of a generic function.

**Decision.** Give each default a function in the namespace of the entry, such as `blood_js_default_0_1() -> u32 { SIZE }`. It has the text and the type from the source, with the type parameters of the exported function. The bridge calls it for a missing argument. Use this for the last parameter too, so there is one path instead of two. Add these functions below the last line of the copy that Blood compiles. The file of the author and its checksum stay the same, and Blood still names the right line in a message.

**Verification.** Use private constants, functions and tables, comments, and type parameters in defaults at the start, in the middle and at the end, in a file, a package and WebAssembly. Cover methods, constructors, slices and maps. Give a default the wrong type and check the line in the message. Compare the generated code of all examples with the code from before the change. Only the bridge differs, in the five files with a default on the last parameter.

## D082. Check `requires` before a call.

**Problem.** Blood can state what a call needs, as in `requires amount <= budget.left`. The builder refused every function with such a condition. Calling it from a plain function helped little, because a broken condition is a trap. In Node, a trap closes the instance of the method. In WebAssembly, it ends the whole module.

**Decision.** Evaluate the conditions before the call. As in D081, a function in the namespace of the entry does this, so a condition can use private names. It has the parameters and the conditions from the source, and it returns the number of the first one that does not hold. Blood only lets a condition read, and the functions in it have to end, so the extra check changes nothing. Blood then repeats it at the start of the function, because it has no way to skip it.

Throw a `RangeError` with the code `ERR_BLOOD_REQUIRES`. The message has the name of the export and the condition as the source spells it, since the author chose these words. The function has not started by then. The instance keeps its state, no callback runs, and buffers stay as they are. Add the conditions to the documentation of the function in the declarations. Leave `ensures` to Blood. It is a promise of the function itself, so breaking it is a mistake in the Blood code and stays a trap.

**Verification.** Break each condition on its own for 18 kinds of arguments, in Node and WebAssembly. Cover all kinds of results, moved and mutable buffers, failures, generics, defaults, callbacks, constructors, methods, properties, iterators, externals and functions of types. Use an instance after each broken condition. Reject calls on workers, the scheduler and an awaited callback. Use private functions in a package. Find the end of 17 forms of clauses, and check the line of a mistake in a condition. Compare the generated code of all existing examples with the code from before the change. Link both Windows targets.

## D083. Keep the length of an array in its type.

**Problem.** Keys, points and matrices always have the same length, and Blood writes them as `[u8; 32]`. The builder refused this type. An author had to take a vector, check its length, copy it into an array and choose an error for a wrong one.

**Decision.** Accept `[T; N]` wherever a `Vec<T>` can stand, except for `move` and external results, which hand over a vector. JavaScript sees the same values as for the vector, so a key stays a `Uint8Array`. The host compares the length before the call and throws a `RangeError` with the expected number. TypeScript can check the length of an ordinary array, so declare a tuple for up to 8 items. A longer one would fill the declaration and help nobody.

Numbers cross as a slice, which the bridge copies into the array. Any other array has the encoding of a vector. Blood can only repeat a value of a type that it copies, so the bridge writes out one call for each item. Booleans are the exception.

Limit the size, because Blood keeps an array on the stack. 32 KB leaves room for several copies in a WebAssembly module, which has one megabyte. Count at least 8 bytes for an item that is no number or boolean. This also limits the calls in a row to 4,096. Blood compiled 8,192 of them in a second, and 16,384 took almost three minutes. Every level of a type that contains itself has arrays of its own, so they can only take 512 bytes together. Accept the length as a written-out number, as Blood does.

**Verification.** Echo arrays of 30 types as arguments, in options, vectors, maps, boxes and tuples, through callbacks and on workers, in Node and WebAssembly. Pass one item too few and one too many in each position, and check the path in the message. Use arrays in defaults, generics, properties, iterators, errors, conditions and packages, around instances, and beside a mutable slice. Call the greatest arrays on the main thread, at the end of the JavaScript stack, on a worker thread and in WebAssembly, and in the deepest tree. Compare keys and signatures with the ones of Node. Compile a strict TypeScript consumer, and check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Repeat failing calls and compare the memory. Run the example in Bun and Chrome. Link both Windows targets.

## D084. Show only the value of a transparent struct.

**Problem.** Blood authors give each kind of id a struct of its own, so that the compiler refuses to mix them up. JavaScript saw an object with one property for each of them, as in `{ id: { raw: 1n } }`. To get a plain `id: 1n`, an author had to use numbers in every public type and convert them in every function.

**Decision.** Let `/// @js transparent` above a struct with one public field show JavaScript the value of the field. Keep the object without the marker, because a second field would otherwise change the API. The bridge builds the struct around an argument and reads the field of a result. The adapter, the browser runtime and their checks only know the value, as for a `Box` (D075). In contrast to a box, a callback passes the value directly, since reading a field costs nothing.

Declare an alias of the value, since a branded type would force every caller to cast (D074). An author who wants one can put `@js type` above the field. A function called `new` does not turn the struct into a class, because a number has no methods.

Refuse an `Option` of such a struct if its value can already be `null`, like an option of an option. Refuse an instance as the only field, since JavaScript holds a handle for it and the struct would be thrown away. A tree needs a type with a name in JavaScript, so refuse a struct that reaches itself without an ordinary struct or enum in between. In any other tree, read a transparent struct again for each use. The types therefore do not depend on the order of the functions.

**Verification.** Pass 21 types as the field of a struct, of a struct in a struct and behind an option, in Node and WebAssembly. Use them as arguments, results and fields, in options, vectors, arrays, maps, boxes and tuples, and as arguments and results of callbacks. Use transparent structs in sets, constants, generics, defaults, conditions, unions, flat enums, errors, properties, iterators and worker calls, around instances, references and other JavaScript values, and from other files of a project. Generate the types of four structs that contain each other with the functions in every order. Compile a strict TypeScript consumer with a type that only a function of the addon returns, and check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Repeat calls and compare the memory. Run the example in Bun and Chrome. Link both Windows targets.

## D085. Move every value that the bridge builds.

**Problem.** `move` only worked for a numeric vector of a free function (D029). Blood borrows any other parameter, so a function that stores its argument had to clone a value that the bridge had just built and then dropped. Blood's own library takes such arguments with `move`, as in `Vec.push`. Authors write their functions in the same way, and the builder refused them.

**Decision.** Accept `move` on every parameter that gets a fresh value for the call. That leaves out a slice, a callback and an instance. Give the value a name in the bridge, and move it into the function. The conditions of the function read it before that. Name a value with its type, since Blood cannot infer the type of every expression. Nothing changes for JavaScript, which passes the same values and keeps its own.

Accept `move` inside the type of a callback too, as in `(move Song) -> ()`. Blood then expects a closure that takes the value over. The closure of the bridge only reads it, and drops it after the call.

**Verification.** Move 30 types into functions that return them without a clone, which Blood refuses for a borrowed value. Repeat this with a condition, with two values for a callback that takes them over, and on a worker, in Node and WebAssembly. Compare the values that JavaScript passed with a copy from before the calls. Use defaults, generics, constructors, methods, properties, failures, references and paths, and a moved number beside a mutable slice. Check the message of each refusal. Compare the generated code of all existing examples with the code from before the change. Repeat calls and compare the memory. Run the example in Bun and Chrome. Link both Windows targets.

## D086. Pass an exception through Blood as a failure.

**Problem.** When a callback threw, the bridge had to stop Blood with a trap. JavaScript got the exception, but Blood never freed the values of the call, and the instances of the call were lost. In WebAssembly, the whole module was. Blood has its own way for a callback that can fail. It writes `fails E` behind the type of the callback, as in `Map.map_values`. The builder refused such a function.

**Decision.** Accept `fails E`. The host keeps the exception and tells the bridge that the callback has failed. The closure of the bridge then fails with an error type of its own, which Blood passes on like any other. After the call, the host throws the exception that it has kept, so its identity survives. Blood cannot catch this failure or look into it. That leaves no way to lose the exception.

A `defer` can call JavaScript again on the way out. Blood sticks to the failure that came first, so the host keeps the first exception. Node refuses most calls while an exception is pending, so take it out of the environment until the end.

Treat the exception as one more error type of the function, beside those of its clause or its `Result`. Blood lets a function leave `E` out of its clause, so accept that too. Keep the trap for a callback without `fails E`, because Blood has no other way out of such a function.

**Verification.** Throw from callbacks with 22 types of results and arguments, in Node and WebAssembly. Throw errors, `undefined`, symbols, frozen objects, functions and Promises, and compare the identity. Return wrong replies. Combine the exception with one, several and no errors of the function, with both kinds of `Result`, external results, conditions, defaults, generics and moved values. Check the order of `defer` blocks that throw, a trap after an exception, and calls inside a callback. Use the instances of a failed call again. Repeat a call that holds 2 MB and compare the memory. Repeat all of this on workers and with rejected Promises, and abort and end them while they wait. Check that the declarations stay the same, and the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Run the example in Bun and Chrome. Link both Windows targets.

## D087. Give Blood the message of an exception.

**Problem.** `fails E` takes an exception through Blood, but Blood cannot catch it. A function that tries another server, or that lists what went wrong, needs the failure as a value. Every callback for it had to catch its own exceptions and return a record or a union. Blood tells its authors to let such a callback return a `Result`. The builder refused that.

**Decision.** Accept a callback that returns `Result<T, str>`. JavaScript returns the plain value, so the declarations only show `T`. Whatever it throws becomes the `Err`, as text. Use the `message` if that is a string, and convert any other value into a string. Both can run JavaScript that throws again, so keep a fixed text for that case. Accept no other error type. JavaScript can throw anything, and only text fits all of it.

Treat a reply of the wrong type, a rejected Promise and a callback that waits for its own call like an exception, as `fails E` does. An aborted call no longer runs its callbacks. Give Blood a message for each of them instead of a trap, so that the function ends on its own and its instances stay usable.

Read the message on the JavaScript thread, before a worker goes on. Blood can go through many failures in one call, so release each exception right away. Refuse `fails E` beside the `Result`, because nothing is left to throw.

**Verification.** Return and throw from callbacks with 23 types of results, in Node and WebAssembly. Throw errors with and without a message, strings, numbers, `undefined`, symbols, frozen objects, functions, a revoked proxy and objects whose message or conversion throws. Return wrong replies and a reply with a getter that throws, and exhaust the stack. Combine the callback with others that use `fails E` or neither, with conditions, defaults, generics, `defer`, moved values, instances and calls inside a callback. Go through 60,000 failures in one call and compare the memory. Repeat this on workers and with rejected Promises, and abort and end them during a callback and while they wait for a Promise. Check that the declarations stay the same, and the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Run the example in Bun and Chrome. Link both Windows targets.

## D088. Use Blood's own timestamp as a Date.

**Problem.** Blood's library has a type for a point in time. The clock returns it, and the functions for RFC 3339 and the calendar use it. The bridge refused it, so an author had to declare `JSDate` and convert between the two units in each function.

**Decision.** Accept `std.time.Timestamp` wherever a `JSDate` can go, and give JavaScript a `Date`. It needs no annotation, because nobody else can declare this type. Blood counts nanoseconds in 64 bits, which end in 1677 and 2262. A Date reaches further, so refuse the rest with a `RangeError` before the call. Keep `JSDate` for the whole range.

Send milliseconds across the boundary for both types, and let the generated Blood code convert them. Round down on the way out, also before 1970, so that the order of two times never changes. JavaScript cannot show what gets lost.

**Verification.** Echo timestamps in 15 kinds of values, alone and through callbacks, in Node and WebAssembly. Compare the nanoseconds in Blood for both limits, the epoch and times before it, and round times on both sides of a millisecond. Refuse the first Date beyond each limit, the limits of a Date, invalid dates and other values, and check that `JSDate` still takes them. Use them in generics, defaults, conditions, errors, properties, workers and awaited callbacks, and compare the clock with `Date.now()`. Compile a TypeScript consumer. Compare the generated code of all existing examples with the code from before the change. Run the example in Bun and Chrome. Link both Windows targets.

## D089. Choose the JavaScript class of a failure.

**Problem.** A failure always arrived as a plain `Error` (D061). JavaScript has classes of its own for a value of the wrong kind, a value outside its range and text that it cannot parse. Its functions throw them, and so do the checks of the bridge. A parser in Blood could not throw a `SyntaxError` as `JSON.parse` does.

**Decision.** Let `/// @js error=TypeError` above an enum choose the class of its failures, and the same words above a variant the class of that one. Accept `TypeError`, `RangeError` and `SyntaxError`, which are the classes that Node-API has functions for. Accept `Error` too, so that a variant can go back to it. Generate no classes. Two copies of a package share those of JavaScript, so `instanceof` works across them. The `code` and the `value` stay as they were, and so does every enum without the setting.

Create the error with the class from the global object of its environment. The function of Node-API for a `SyntaxError` needs version 9, and the addons ask for version 8. One way for all classes also matches the browser runtime.

Name the class of each variant in the declarations. TypeScript sees the same shape in all of them, so a check of `code` still narrows the value. A setting above a variant has no effect unless the enum is an error, so the build stops and names the missing marker.

**Verification.** Throw each class from functions, both kinds of results, constructors, methods and iterators, in Node and WebAssembly, and compare the prototype, name, message, stack and own properties. Use several error types in one clause. Reject from workers and awaited callbacks, and load the addon in a second thread. Compile a strict TypeScript consumer, and check the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Repeat failing calls and compare the memory. Run the example in Bun and Chrome. Link both Windows targets.

## D090. Give an instance to a function that owns it.

**Problem.** A function could only borrow an instance (D057). One that joins two lists had to copy the second, and a builder had to clone its content in the last step. Blood writes `move` for both, and the builder refused it, because JavaScript could still use the instance afterwards.

**Decision.** Accept `move` on a receiver, a parameter and an `Option` of a class. The call takes the state out of the store and does not put it back. The host then frees the place of the instance and closes it, as `dispose()` does. A later call throws `ERR_BLOOD_DISPOSED`, and another `dispose()` does nothing.

Keep the instance usable if the function never ran. That covers a wrong argument, a broken condition and a call that was aborted before it started. Once Blood has the state, nothing can bring it back. A function that fails therefore ends its instances too. Like a changed instance, a moved one has to differ from the others in the call.

Refuse `move` on the receiver of a property, an iterator and a method with `@js this`. JavaScript uses each of these again after the call. Write into the declarations which instances a call disposes of, since a type cannot say it.

**Verification.** Move receivers, parameters, options, externals and the arguments of constructors, in Node and WebAssembly. Return new instances and lists of them. Pass wrong values, one instance twice, disposed instances and broken conditions, and use the instances again. Fail with both kinds of `Result`, a clause and the exception of a callback. Use an instance while its call still runs. Repeat this on workers, with calls that abort before and after they start. Trap. Move, dispose and collect thousands of instances in turns, and compare the state of the remaining ones. Check the declarations and the source line of each refusal. Compare the generated code of all existing examples with the code from before the change. Repeat calls and compare the memory. Run the example in Bun and Chrome. Link both Windows targets.

## D091. End an instance with a function of its class.

**Problem.** Blood holds open files and sockets in linear values such as `std.os.Fd`, and never drops one on its own. A class could not contain them. The builder did not read `pub linear struct`, and `dispose()` could only free memory. A reader had to open its file again in each call.

**Decision.** Accept `pub linear struct` as a class and mark the function that ends it with `/// @js dispose`. It takes the receiver with `move` (D090) and nothing else, returns nothing and may fail. `dispose()` and `Symbol.dispose` run it like any other method, so JavaScript gets its error. The instance ends even then, because Blood already has the state. Leave its own name out of the exports, so that there is one way to end an instance. A linear class without such a function stops the build. An ordinary struct can have one as well, for example to write a last line.

Call the same function from the finalizer and when the environment closes, with the services that it needs. Ignore its error there, since no caller can handle it. In WebAssembly a trap in a finalizer closes the module as usual, but does not reach the page as an uncaught exception.

Move each state out of its store (D066) before the function runs. The function can take long or trap, and an open store would strand every other state. Use the same store for all classes. It now empties a slot instead of overwriting it, because Blood refuses to overwrite a linear value.

Refuse a linear type outside a class, since JavaScript cannot copy it. Refuse a linear class inside a map, an array of a fixed length and a type that contains itself, since Blood cannot take a value out of those. A trap still loses the state of its instances, and the resource with it.

**Verification.** Lend, change, move and return instances in every position, in Node and WebAssembly. End them with `dispose()`, `using`, a loop that stops early, the garbage collector, a worker thread that returns, exits, throws or is terminated, and a process that has nothing left to do. Let each instance write its name into a file when it ends, and check that thousands of them do so once. Fail and trap in the function, and check that the other instances still end. Abort a call whose result nobody receives. Count the open files of the example, with an early `break`, a broken line and a missing file. Check the declarations with a strict TypeScript consumer and the source line of each refusal. Compare the generated code of all existing examples with the code from before the change, and time calls in both. Run the class in Bun and Chrome. Link both Windows targets.

## D092. Go on without the answer of a callback.

**Problem.** A worker waits for a reply after every call (D007), even from a callback that returns nothing. A search that reports its matches paid for a round trip between two threads each time, and stood still while JavaScript handled the match. Collecting the matches in a list avoided that, but showed nothing until the end.

**Decision.** Let `/// @js async queue` and `/// @js await queue` queue the calls of callbacks that return nothing. Copy a call with everything that its arguments point to, and let Blood go on. Ask for the word, because Blood can no longer rely on what a call has done in JavaScript. A callback with an answer still makes Blood wait. It runs behind the queue, so JavaScript sees all calls in the order that Blood made them.

Give each call its own turn of the thread-safe function, so that Promises, timers and I/O run in between. Settle the Promise after the last call. With `await`, start a call only after the Promise of the one before has settled.

Bound the queue by bytes, because one call can carry a number or a whole file. Blood waits at 1 MB and goes on at half of it, so that the threads do not hand over after every call. Accept a call that is larger than that on its own.

End the queue at the first exception. Reject the Promise with it, even if Blood has already returned a result, because nobody else can report it. Blood learns about it at its next call, as with any other exception (D086). If that call returns a `Result`, its message says that an earlier callback threw (D087). Treat an abort the same way.

Refuse the word on a synchronous function, which calls JavaScript directly, and where no callback returns nothing.

**Verification.** Make tens of thousands of calls and compare their order and sum. Queue every kind of argument and change the values afterwards. Prove with a file that Blood goes on during a call, and that it stops at a full queue until JavaScript has caught up. Mix in callbacks with answers and with a `Result`. Throw any value from the first, a later and the last call, and abort at the start, later and with a full queue. Return Promises that settle late, reject, never settle or wait for their own call. Read a stream ahead of its consumer. Use instances before, during and after the calls. Use a pool of one thread. End a thread and the process in the middle of the calls. Run all of this with the address and the thread sanitizer, and make sure that both report a planted bug. Check the declarations with a strict TypeScript consumer and the source line of each refusal. Compare the generated code of all existing examples with the code from before the change, and time a call in both. Run the example in Bun. Link both Windows targets.

## D093. Export from several files.

**Problem.** Only the entry exported functions (D076). A binding of some size either kept everything in one file or repeated the functions of its other files as wrappers. A class could not have a wrapper, because its methods belong to its type. So every class had to stand in the entry with all of its methods.

**Decision.** Let `/// @js export image.filters` above the namespace of the entry export that namespace: its public functions, its classes and its marked constants, as if they stood in the entry. Without a name, the line means the other files that share the namespace of the entry. Ask for the line, because a public function is often meant for other Blood modules, and because existing projects must keep their exports. Read it only in the entry. That remains the one place where an author decides what JavaScript can call.

Look for the namespace in the package of the entry and then in the rest of the workspace, in the order that D076 uses for types. The package of the entry has to declare the capabilities of everything that it exports.

Keep one flat list of names, and stop at two equal ones. Follow the order of the lines and then of the file paths, because each system lists a folder in its own order and a package must not depend on that.

A default or a condition can use private names of its file (D081, D082). Append the functions that evaluate them to the staged copy of that file, in its own namespace.

Skip the files that Blood treats as tests. A build does not compile them, so the bridge could not call their functions.

Rebuild in Vite's dev server when a new Blood file appears, because it can add exports without an edit of the entry. Leave `vite build --watch` alone. It can only watch a whole folder, and its own output can lie inside one.

**Verification.** Export functions, constants, grouped functions and every kind of class from the namespace of the entry, two other namespaces, a file with several namespaces and another package, in Node and WebAssembly. Use private names in defaults and conditions, type arguments, callbacks, failures, a class that one file declares and another uses, a service, worker threads and the `async` option. Check the order of the exports, the file and line of each refusal, equal names, test files and capabilities. Add a file while `types --watch` and a Vite dev server run. Then run the whole test suite with a patched builder that moves every standalone file into a project whose entry only exports it. Compare the generated code and the declarations of all existing examples with those from before the change. Run the example in Bun, and link both Windows targets.
