# Export a generic function

**Problem.** Every native or WebAssembly entry point needs concrete argument and return types. A JavaScript number alone cannot tell the compiler whether to use `i32` or `f64`, and a function returning `Option<T>` might take no arguments.

**Decision.** Write one `/// @js` line per specialization immediately above a public free function. List the concrete Blood types in parameter order. Each line generates its own checked signature and an explicit call to the same generic Blood function. The compiler checks the function body and any trait bounds.

```blood
namespace generics

/// Copy the supplied value.
/// @js types=i32 name=copyInt
/// @js types=str name=copyText
pub fn copy<T: Clone>(value: T) -> T { value.clone() }
```

Use `name=` to give each specialization a distinct JS name. Omitting it keeps the Blood name. Separate multiple type arguments with commas and no spaces, as in `types=i32,str`. Write a type of the standard library with its full name, such as `types=std.json.Value`. Mark a Node specialization with `async` on its own directive. Use the JS names with `--async` or the build API to select workers while keeping the source usable on WebAssembly.

Try the [example](../examples/generics.blood) from the repository root after `pnpm build`.

```sh
node --import @farming-labs/blood-js/register --input-type=module <<'JS'
import { copyInt, copyText, swap, absent } from "./examples/generics.blood"
console.log(copyInt(42), copyText("ok"))
console.log(swap(42n, "value"))
console.log(absent())
JS
```

`swap` accepts a bigint and a string, then returns a `[string, bigint]` tuple. Calling `absent()` returns `null`. Its declaration is `number | null` because `types=i32` selects the type inside `Option<T>`.

**Alternatives.** Handwritten concrete wrappers remain valid. Runtime overload selection is ambiguous for numeric values and empty containers.

**Scope.** Type arguments must be supported owned values. The resulting parameters and return value must obey the same rules as concrete bindings. Use a public free function to expose behavior from a generic class or a method. Recursive types, generic record declarations and arbitrary type expressions remain outside the binding grammar.

**Verification.** The [binding tests](../test/generics.test.mjs) compile the example for Node and WebAssembly. They check numeric ranges, UTF-8, typed arrays, tuple order, explicit return types, TypeScript inference, declared errors, source imports and worker cancellation. An unsatisfied trait bound must leave the previous addon usable.
