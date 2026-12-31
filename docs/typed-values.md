# Typed JavaScript values

## Binding decision

Some functions need a symbol, a particular object or the current global. An unrestricted `JSValue` offers no check on that boundary. Use the same call-scoped slot for each typed wrapper and validate the JavaScript value in both directions. Blood can pass a slot through a callback or collection without copying the object. Returning a slot as a different wrapper requires a matching value in the current invocation.

The annotation goes immediately above a public struct containing exactly `pub slot: u64`. An unannotated struct remains an ordinary record.

| Annotation      | Blood type    | TypeScript type     | Runtime check                                      |
| --------------- | ------------- | ------------------- | -------------------------------------------------- |
| `@js opaque`    | `JSValue`     | `unknown`           | Any value in this invocation                       |
| `@js symbol`    | `JSSymbol`    | `symbol`            | A symbol primitive                                 |
| `@js object`    | `JSObject`    | `object`            | A non-null object or function                      |
| `@js global`    | `JSGlobal`    | `typeof globalThis` | The exact global object of the current environment |
| `@js null`      | `JSNull`      | `null`              | Explicit `null`                                    |
| `@js undefined` | `JSUndefined` | `undefined`         | Explicit `undefined`                               |

```blood
@derive(Copy)
/// @js symbol
pub struct JSSymbol { pub slot: u64 }

pub fn key(value: JSSymbol) -> JSSymbol { value }
```

```js
const symbol = Symbol("cache")
console.assert(addon.key(symbol) === symbol)
```

Use these types in parameters, results, records, arrays or callbacks. The host rejects a mismatched argument or callback reply with `ERR_INVALID_ARG_TYPE`. A stale slot or a result whose value fails the declared kind raises `ERR_BLOOD_VALUE`. Slots expire after the call, including an asynchronous call. Use [references](references.md) for values retained between calls.

## Verification

Build the [example](../examples/typed-values.blood) with native and Wasm targets. Check exact identity including a foreign global, mismatched casts, callback arguments and replies, worker calls, arrays, ordinary unmarked records and strict TypeScript declarations. Run `pnpm build && node --test test/typed-values.test.mjs`.
