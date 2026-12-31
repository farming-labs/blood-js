# Retain a JavaScript value across calls

`JSValue` lasts for one call. Use a `JSReference` when Blood needs to remember a JavaScript value and return it to its owner later.

## Design decision

JavaScript owns the reference. The native addon exposes an opaque Node-API external. WebAssembly exposes an opaque handle scoped to one instance. Blood can copy and store a 64-bit slot. It never receives a pointer to JavaScript memory. A slot stored in Blood has no ownership of its own. Treat the handle as opaque. On Node 24, using a native external as an object prototype can terminate the process.

The binding must preserve identity for objects, functions, primitives and cycles. It must reject a handle from another environment, a forged handle and a slot from a completed invocation. Explicit disposal and garbage collection must release the value, including when a payload points back to its handle. The [reference tests](../test/references.test.mjs) exercise these rules across both runtimes, the native loaders, TypeScript consumers and cancellation.

## Keep a handle alive

Add this marker and struct to the entry file. The complete [example](../examples/references.blood) stores a reference in a Blood class.

```blood
@derive(Copy)
/// @js reference
pub struct JSReference { pub slot: u64 }

pub struct Bookmark { priv item: JSReference }

pub fn Bookmark.new(item: JSReference) -> Bookmark {
    Bookmark { item }
}

pub fn Bookmark.read(mark: Bookmark) -> JSReference {
    mark.item
}
```

The marker adds three exports. Keep the result of `createReference` until the last use, including when a class keeps the slot.

```js
import assert from "node:assert/strict"
import { Bookmark, createReference, getReference, disposeReference } from "./dist/index.js"

const value = { name: "draft" }
const handle = createReference(value)
const mark = new Bookmark(handle)
try {
  value.name = "published"
  assert.equal(mark.read(), handle)
  assert.equal(getReference(mark.read()), value)
} finally {
  mark.dispose()
  disposeReference(handle)
}
```

- `createReference(value)` accepts any JavaScript value, including `undefined`. The returned `JSReference<T>` keeps the value alive.
- `getReference(handle)` returns the original value. TypeScript infers `T` for a handle you created. A handle returned by Blood has type `JSReference<unknown>` because Blood may choose another reference.
- `disposeReference(handle)` releases the value immediately. Repeated disposal is safe. Closing a class and disposing a reference are separate operations.

If you drop the last JavaScript handle, the garbage collector may reclaim both the handle and the value. Returning that stale slot from Blood, passing a disposed handle or using another addon's handle raises `ERR_BLOOD_REFERENCE`. The same check applies between WebAssembly instances. A worker must create its own handle. Never build a slot from a number or a `JSValue`.

A pending native call holds the input handle until it finishes, including cleanup after cancellation. It passes only the slot to worker code. Disposing the handle during a call invalidates it immediately. If Blood subsequently returns the slot, the promise rejects with `ERR_BLOOD_REFERENCE`.

To own a Blood value from JavaScript, use a [typed external](./externals.md).
