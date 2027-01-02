# Own a Blood value from JavaScript

Use a typed external when JavaScript should hold a Blood value and pass it back to an operation. The fields stay in Blood. To retain a JavaScript value instead, see [JavaScript references](./references.md).

## Design decision

An opt-in `/// @js external` on a class struct changes its JavaScript binding into a callable factory. Operations receive the external as their first argument. The binding reuses the class box, reentry check, disposal path and finalizer. Node exposes a type-tagged Node-API external. WebAssembly uses a frozen handle tracked by its existing class machinery. Neither API accepts a memory address.

The [external tests](../test/externals.test.mjs) cover a release addon and its loaders, WebAssembly, direct imports and a strict TypeScript consumer. They check mutation, argument errors, reentry, disposal, garbage collection, worker teardown, foreign handles, forged objects and ordinary classes used alongside externals.

## Define the factory

Put the marker directly above the public struct. Its `new` function creates the value. A method takes the owner as its first argument, just like an ordinary Blood class.

```blood
/// @js external
pub struct Counter { priv total: i32 }

pub fn Counter.new(initial: i32) -> Counter {
    Counter { total: initial }
}

pub fn Counter.add(mut counter: Counter, amount: i32) -> i32 {
    counter.total += amount
    counter.total
}
```

Build [the example](../examples/externals.blood) or import it with `node --import @farming-labs/blood-js/register`. A factory call returns an opaque handle with no public fields or methods.

```js
import assert from "node:assert/strict"
import { Counter } from "./dist/index.js"

const counter = Counter(20)
try {
  assert.equal(Counter.add(counter, 22), 42)
  assert.equal(Counter.read(counter), 42)
} finally {
  Counter.dispose(counter)
}
```

In TypeScript, `Counter` also names the handle type. Only a handle of that type can go into `Counter.add`. Static functions declared without the owner argument remain ordinary functions on the factory. Use explicit methods for reads and writes. Static methods that do not return a handle can [run on a worker](usage.md#keep-state-in-blood). For methods and factories that use handle state, replace the struct marker with `/// @js external portable` and [select each worker method](usage.md#run-class-methods-on-a-worker). Creation through `Type.new` stays synchronous. Leave it out if only other functions should create the value. Other functions and classes in the same file can [take and return handles](usage.md#keep-state-in-blood) as well. Wait for a pending method to finish before using or disposing of that handle again. Property accessors and passing the owner as a plain record are unsupported.

## Handle lifetime

- Keep the handle in its originating addon environment or WebAssembly instance. An object shaped like a handle, another factory's handle or a handle from another instance raises `ERR_BLOOD_RECEIVER` from a method and `ERR_INVALID_ARG_TYPE` as any other argument. Create a separate value in each worker.
- Treat a native external as opaque. Pass it to its factory's operations. Never use it as an object prototype. On Node 24, `Object.create(handle)` can terminate the process before any addon code runs.
- Call `Counter.dispose(counter)` to drop the Blood value immediately, and to [close what it holds](usage.md#close-a-resource). Calling it again is safe. Other operations on a disposed handle raise `ERR_BLOOD_DISPOSED`. A finalizer handles values left to garbage collection.
- A callback cannot reenter or dispose the same handle while its method is running. Both attempts raise `ERR_BLOOD_BUSY`. A native trap closes [every handle of the call](usage.md#keep-state-in-blood). The WebAssembly runtime closes the instance after a trap.
- A `JSReference` can retain a handle by identity. Disposing the reference releases its ownership of the handle. Disposing the Blood value invalidates every alias of the handle.
