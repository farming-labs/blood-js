# Use blood-js

Start with the [quickstart](../README.md#try-it-from-source). Run the commands and JavaScript examples from the repository root.

## Develop and build

### Type-check direct imports

Enable `allowArbitraryExtensions` in your TypeScript configuration and generate a declaration beside the source.

```sh
node dist/cli.js types examples/math.blood
```

This writes `examples/math.d.blood.ts`. Use `--watch` to regenerate it on save. The command leaves hand-written declarations alone. Remove the generated file to undo it. The Node import hook reads `@js` settings in the source. Match any additional Vite async selections with `--async name`.

`generateTypes({ entry, async })` returns the declaration text without writing it. It checks public signatures. Only a full build checks the function bodies. The compiled package always includes its own declarations.

### Name a JS export and select a worker

Add a documentation comment directly above a public function. The [tasks example](../examples/tasks.blood) keeps the Blood name and exports a JavaScript function called `applyTwice`.

```blood
/// Apply a JavaScript transformation twice on the calling JS thread.
/// @js async name=applyTwice
pub fn apply_twice(input: i32, transform: i32 -> i32) -> i32 {
    transform(transform(input))
}
```

```js
import { applyTwice } from "./examples/tasks.blood"

console.log(await applyTwice(40, (n) => n + 1)) // 42
```

Both settings are optional. Attributes such as `@inline` can stand above or below them. A misspelled `@js` line, or one without an exported declaration directly below it, stops the build. `name=` also works on methods, [exported constants](#export-a-constant), [types, fields and variants](#rename-a-type-a-field-or-a-variant). The other documentation lines appear in [the generated types](#show-documentation-in-an-editor). Use the JS name in `--async` and the build API. `@js async` applies to free functions, stateless static methods and [portable class methods](#run-class-methods-on-a-worker). It requires Node and prevents building that source for WebAssembly.

### Rename a type, a field or a variant

Put `/// @js name=publicName` above a public struct, an enum, a field or a variant to give it another name in JavaScript. The [example](../examples/names.blood) keeps `max_age` in Blood and uses `maxAge` in JavaScript.

```blood
/// @js name=CacheOptions
pub struct Cache {
    /// The time in seconds.
    /// @js name=maxAge
    pub max_age: u32,
    pub scope: Scope = .Public,
}

/// Who can keep a response.
/// @js enum
pub enum Scope {
    /// @js name=public
    Public,
    /// @js name=private
    Private,
}
```

```js
import { Scope, cacheControl } from "./examples/names.blood"

console.log(cacheControl({ maxAge: 60 })) // public, max-age=60
console.log(cacheControl({ maxAge: 60, scope: "private" })) // private, max-age=60
console.log(Scope.Private) // private
```

Arguments, results, error messages and the generated types use the new name. The name from Blood no longer works, so `{ max_age: 60 }` throws. Renaming a variant changes its string, its `tag` in a union or its `code` in an [error](#give-each-failure-a-code). An object exported with `@js enum` keeps its keys from Blood and changes the values.

Put `/// @js case=kebab-case` above an enum to convert all of its variants. `NotFound` then becomes `not-found`. Choose from `lowercase`, `UPPERCASE`, `camelCase`, `snake_case`, `SCREAMING_SNAKE_CASE` and `kebab-case`. A number stays with the word in front of it, as in `http2-stream`. A `name=` above a variant always wins.

Attributes such as `@std.Json(rename: "max-age")` can stand beside these lines. Only Blood reads them. They change the JSON that Blood writes, but no name in JavaScript.

Combine the name with another setting on the same line, such as `/// @js class name=Reader`. A type needs a valid identifier. A field or a variant can also contain any of `@ # : . / + -`, as in `content-type` or `text/html`. The build stops if two names collide, or if no export uses the renamed declaration.

### Use a reserved word as a name

A field, a variant or a method can use any word, such as `default`, `class` or `delete`. Blood needs `r#` in front of its own keywords, and JavaScript gets the name without it. The [example](../examples/router.blood) has a field and a parameter called `match`.

```blood
/// Where to send the requests for a path.
pub struct Rule {
    /// The start of the path.
    pub r#match: str,
    pub to: str,
    /// Use this rule if no other one matches.
    pub default: bool = false,
}

/// Remove the rules for a path, and tell if there were any.
pub fn Router.delete(mut router: Router, r#match: str) -> bool {
    let before = router.rules.len()
    router.rules.retain { rule => rule.r#match != r#match }
    router.rules.len() < before
}
```

```js
import { Router } from "./examples/router.blood"

const router = new Router()
  .add({ match: "/api/", to: "api.internal" })
  .add({ match: "/app/", to: "web.internal", default: true })

console.log(router.find("/api/users")) // api.internal
console.log(router.delete("/api/"), router.find("/api/users")) // true web.internal
```

A function, a constant or a parameter needs a name that JavaScript can declare, so `default` or `return` stops the build there. Use `/// @js name=` to give a function or a constant another name. A public type cannot start with `r#`. The names `then`, `constructor`, `prototype` and `caller` do not work for a method. `dispose` is the name of [the one that ends an instance](#close-a-resource).

### Use camelCase for a whole file

Put `/// @js camelCase` above the namespace to convert every name in snake_case. Blood keeps its own names, as in the [example](../examples/retry.blood).

```blood
/// @js camelCase
namespace retry

/// How long to wait between two attempts.
pub struct RetryOptions {
    /// The wait before the first retry.
    pub base_delay_ms: u32 = 100,
    /// The longest wait.
    pub max_delay_ms: u32 = 10000,
}
```

```js
import { retryDelay } from "./examples/retry.blood"

console.log(retryDelay(3)) // 300
console.log(retryDelay(30, { maxDelayMs: 2000 })) // 2000
```

This covers functions, methods, properties, parameters, constants and the fields of structs and variants. Types and variants keep their names, and so does a name with a capital letter, such as `MAX_RETRIES`. An explicit `name=` always wins. Two names that become equal stop the build. Without this line, every name stays as written.

### Show documentation in an editor

The generated types contain the documentation comments of functions, methods, constants, classes, structs, fields, enums and variants. Tags such as `@deprecated` work as in TypeScript. This comes from the [example with an options object](../examples/defaults.blood).

```blood
/// How to lay out a paragraph. JavaScript can leave out each setting.
pub struct Layout {
    /// The longest line, including the indent.
    pub width: u32 = WIDTH,
```

```ts
/**
 * How to lay out a paragraph. JavaScript can leave out each setting.
 */
export interface Layout {
  /**
   * The longest line, including the indent.
   */
  width?: number | undefined
```

TypeScript has no place for a comment on one member of a union. The comment of an enum lists its documented variants instead. Lines that start with `//` stay in Blood.

### Refine a TypeScript type

The declarations follow the Blood types, which sometimes say less than you know. A `JSValue` is `unknown`, and the arguments of a callback are called `arg0`. The following lines replace one type each. The [example](../examples/sorting.blood) sorts any items and keeps their type.

```blood
/// Sort a copy of the items by the text that `key` returns for each one.
/// @js template T
/// @js param items: readonly T[]
/// @js param key: (item: T) => string
/// @js returns T[]
pub fn sort_by(items: Vec<JSValue>, key: JSValue -> str) -> Vec<JSValue> {
```

```ts
import { sortBy } from "./examples/sorting.blood"

const users = [
  { name: "Sol", age: 28 },
  { name: "Ada", age: 36 },
]
const [first] = sortBy(users, (user) => user.name)
console.log(first?.age) // 36
```

Use `/// @js type` above a field of a struct or a variant.

```blood
pub struct Request {
    /// @js type `/${string}`
    pub path: str,
}
```

Each type takes the rest of its line. Repeat `| null` for an `Option`. Optional parameters, the `AbortSignal` and the `Promise` of a worker call stay generated. For an iterator, `returns` names the type of one item.

These lines only change the declarations. The binding still checks the Blood type when it runs, so the path above accepts any string from JavaScript. Use an [enum](#use-an-enum-at-runtime) to reject other values.

### Build a native package

```sh
node dist/cli.js build examples/math.blood --release --async sum -o .blood-js/math
node examples/release.mjs
```

The output includes one platform-specific `.node` binary, ESM and CommonJS loaders, declarations for both module systems, and a package manifest. You can use any of the three entry points.

```js
import { add, sum } from "./.blood-js/math/index.js"

console.log(add(20, 22))
console.log(await sum(Uint8Array.of(1, 2, 3)))
```

```js
const math = require("./.blood-js/math")
const { binary } = require("./.blood-js/math/package.json").bloodJs
const raw = require("./.blood-js/math/" + binary)

console.log(raw.add === math.add) // true
```

### Start a project

For the published CLI, follow the [npm quickstart](deployment.md#use-the-cli-in-another-project). The [source build](../README.md#try-it-from-source) also generates a private npm project with its own scripts. From the repository root, run these commands.

```sh
node dist/cli.js new math
cd math
npm install
npm run dev
npm test
```

`new` requires a fresh directory and writes files without installing packages. The starter pins the builder to the CLI version that created it. `npm run dev` imports `src/lib.blood` directly and prints `42`. After editing the source, run it again. `npm test` runs `npm run build` to compile a release addon, then tests the generated ESM entry point.

The default entry is `src/lib.blood` and output is `dist`. Use a dedicated output directory. `--watch` rebuilds after saves and preserves the last successful build if compilation fails. Restart a running process to load new code.

### Package several native targets

Build once per target using the same source and `--async` selections. Copy the complete build directories to one machine, then run the following.

```sh
node dist/cli.js artifacts builds/macos builds/linux-x64 builds/linux-arm64 -o .blood-js/combined
```

The [combined package](deployment.md#combine-native-builds) selects a matching binary at load time. This step requires no compiler and does not publish anything.

### Use the build API

```js
import { build } from "@farming-labs/blood-js"

const result = build({
  entry: "examples/math.blood",
  outDir: ".blood-js/math",
  release: true,
  async: ["sum"],
})
console.log(result.binary, result.exports)
```

`build` is synchronous. It returns absolute paths for `outDir`, `binary`, `esm`, `cjs`, and `types`, plus the exported names. Compile before serving requests. Build failures include a code and compiler diagnostics. Invalid declarations report a file, line and column.

## Which calls run asynchronously?

By default the caller waits for Blood to finish. Select CPU-intensive exports with `--async name` once per function. These functions and exports marked `@js async` return Promises. The addon validates arguments and copies input buffers before queueing work on [Node's worker pool](https://nodejs.org/api/n-api.html#simple-asynchronous-operations). For a numeric `Vec<T>`, the adapter builds the private vector before queueing. The worker takes ownership of it. If all shared handles are busy, the worker builds its vector from a native snapshot. The worker calls Blood and records the result or trap. Node resolves or rejects the Promise on the JavaScript thread.

Node shares its pool with other work, including file I/O. For a CPU job that can split work across Blood threads, mark an eligible function or method with `/// @js async tasks` and declare `needs { std.tasks.Tasks }`. The [scheduler example](concurrency.md) computes a row with `std.tasks.par_map`. A package must grant `.Scheduler`. Set `BLOOD_THREADS` before launching Node. For callbacks that need to wait for JS I/O, use [`@js await`](#await-javascript-from-blood). For callbacks that only report something, add [`queue`](#report-progress-without-waiting).

Pass an optional final `AbortSignal` to any async export. This works when requiring the raw binary too.

```js
const controller = new AbortController()
const pending = sum(Uint8Array.of(1, 2, 3), controller.signal)
controller.abort()
await pending // rejects with AbortError, code ERR_BLOOD_CANCELLED
```

An already aborted signal prevents queueing. Aborting a pending call rejects its Promise and asks Node to cancel queued work. If Blood has started running, it finishes and the addon discards its result. Cancellation cannot undo side effects.

## Functions and values

Use one namespace per standalone file. The binding generator exposes explicit top-level `pub fn` declarations and [marked constants](#export-a-constant). Keep helpers private. Select concrete [generic specializations](generics.md) with `/// @js types=i32 name=identityInt`. Name [files, the clock and other services](#use-files-the-clock-and-other-services) in `needs`. Builds run offline. An enclosing `package.blood` enables [dependency resolution](projects.md) and source tracking. The entry's public declarations form the JS API. In a project, the entry can [export other files](projects.md#export-from-several-files) and [use their types](projects.md#use-types-from-other-files).

| Blood                                  | JavaScript           | Boundary                                                                 |
| -------------------------------------- | -------------------- | ------------------------------------------------------------------------ |
| `i8`, `u8`, `i16`, `u16`, `i32`, `u32` | `number`             | Whole numbers in range                                                   |
| `f32`, `f64`                           | `number`             | Finite inputs, rounded to the selected precision                         |
| `i64`, `u64`                           | `bigint`             | Exact 64-bit range                                                       |
| `std.time.Timestamp`                   | `Date`               | From 1677 to 2262. [Results round down](#pass-a-date) to milliseconds    |
| `JSDate`                               | `Date`               | Signed milliseconds since the Unix epoch                                 |
| `JSBigInt`                             | `bigint`             | Pass any size through Blood. JavaScript handles arithmetic               |
| `bool`                                 | `boolean`            | No coercion                                                              |
| Type with a `where` rule               | Its base type        | Blood [checks the rule](#check-a-number-with-a-rule) before the call     |
| `Option<T>`                            | `T \| null`          | Scalars, strings, dates, arrays, maps, sets, records, tuples and enums   |
| `Box<T>`                               | Same as `T`          | JavaScript only sees [what is inside](#pass-a-tree)                      |
| Struct with `@js transparent`          | Same as its field    | One public field. Blood [keeps the type](#give-an-id-a-type-of-its-own)  |
| `str`                                  | `string`             | UTF-8, including embedded NULs                                           |
| `[T]`                                  | Matching typed array | Numeric input or input-backed result. JS owns a copy of the result       |
| `Vec<T>`                               | Typed array or array | Numeric elements use typed arrays. Node returns a `Buffer` for `Vec<u8>` |
| `[T; N]`                               | Typed array or array | Exactly [N items](#fix-the-length-of-an-array), such as the 32 of a key  |
| `Map<str, T>`, `std.BTreeMap<str, T>`  | Plain object         | Own enumerable string keys. A tree returns them sorted                   |
| `Set<T>`, `std.BTreeSet<T>`            | `Set`                | Scalars, strings and fieldless enums                                     |
| Public struct                          | Object               | Public fields as own properties. A field with a default can be missing   |
| Fieldless enum                         | `string` or `number` | Exact names by default. [Numbers](#use-an-enum-at-runtime) on request    |
| Enum with data                         | Union                | Tagged by default. Change it with `@js tag=type` or `@js union`          |
| Tuple                                  | Tuple                | Array with matching length, order and types                              |
| [Class](#keep-state-in-blood)          | Instance             | A whole parameter, or any part of a result. `Option<T>` adds `null`      |
| `T -> R`, `(A, B) -> R`                | Function             | A parameter that [Blood calls](#call-javascript-from-blood)              |
| `Result<T, E>`, `fails { E }`          | `T`                  | A failure throws or rejects. [Give it a code](#give-each-failure-a-code) |
| `()`                                   | `undefined`          | Return only                                                              |

Write Blood's own types with or without `std.`, as in `Vec<u8>` and `std.Vec<u8>`. If the file declares a `Box` or a `Result` of its own, the bare name means that type, and `std.Box` is still the one of Blood.

Wrong arity or type throws a `TypeError`. Out-of-range values throw a `RangeError`. Native traps surface as `ERR_BLOOD_TRAP`. Async functions reject the Promise for these failures. The next call can still succeed.

### Pass an optional value

Use `Option<T>` for a value that can be absent. Pass `null` explicitly. The field or argument is still required, unless it has a [default](#leave-out-a-value-that-has-a-default). The [lookup example](../examples/nullable.blood) returns `Option<User>`, where `User.level` is itself an optional enum.

```js
import { display, lookup } from "./examples/nullable.blood"

console.log(lookup(true)) // { name: "Ada", level: "Writer" }
console.log(display(null)) // "Guest"
console.log(display({ name: "Ki", level: null })) // "Ki"
```

TypeScript exposes `User | null` and `(User | null)[]` for `Option<User>` and `Vec<Option<User>>`. Nested options and borrowed slices cannot be optional. For a [plain union](#pass-a-union-without-tags), use one fieldless variant for `null`.

### Leave out a value that has a default

Give a parameter or a struct field a default in Blood, and JavaScript can leave it out. The [example](../examples/defaults.blood) declares `wrap(text: str, layout: Layout = .{})`, where each field of `Layout` has a default, and `rule(width: u32 = WIDTH, mark: str = "-")`.

```js
import { rule, wrap } from "./examples/defaults.blood"

const text = "Blood fills in every value that JavaScript leaves out."
console.log(wrap(text)) // ["Blood fills in every value that", "JavaScript leaves out."]
console.log(wrap(text, { width: 24, limit: 1 })) // ["Blood fills in every"]
console.log(rule(3)) // "---"
console.log(rule(undefined, "=").length) // 40
```

A missing argument, a missing property and `undefined` all select the default, in functions, methods and constructors. `null` does not, so a wrong value still throws. An inherited property throws too, because the binding reads only own properties. TypeScript marks these parameters and properties as optional. Pass `undefined` for a parameter in front of a callback or an `AbortSignal`.

Blood evaluates the defaults, so they can use private constants and functions of the file. A callback, a mutable slice or an opaque value cannot have a default, and an instance can only default to `.None`. JavaScript still has to pass every field of an enum payload.

A record that Blood returns always has all of its fields. If the same struct is also a parameter, the declarations contain a second type for the result, such as `$Layout` beside `Layout`.

### Store or change an argument

Blood borrows an argument, so a function that stores or changes one has to clone it first. Put `move` in front of the parameter to own the value instead. The binding makes a new one for every call anyway. The [example](../examples/playlist.blood) declares these functions.

```blood
pub fn Playlist.add(mut list: Playlist, move song: Song) { list.songs.push(move song) }

pub fn Song.rename(move song: Song, move title: str) -> Song {
    song.title = move title
    song
}
```

```js
import { Playlist, Song } from "./examples/playlist.blood"

const song = { title: "Tizita", seconds: 254 }
const list = new Playlist()
list.add(song)
list.add(Song.rename(song, "Tizita (live)"))
console.log(list.titles) // ["Tizita", "Tizita (live)"]
console.log(song.title) // "Tizita"
```

JavaScript passes the same values as without `move` and keeps its own. A slice such as `[u8]` and a callback stay with JavaScript, so the build refuses `move` there. An instance of a class [ends with the call](#give-an-instance-to-blood). A callback can also own the values that it gets, as in `next: (move Song) -> ()`.

### Check a number with a rule

A Blood type can add a rule to a number or a `bool`. Blood then checks each value from JavaScript before the call starts. The [example](../examples/mixer.blood) limits the volume of a channel.

```blood
/// How loud a channel plays, from silence to full volume.
pub type Volume = f64 where self >= 0.0 && self <= 1.0

/// One line of a mixing desk.
pub struct Channel {
    pub name: str,
    pub volume: Volume = 1.0,
}
```

```js
import { fade } from "./examples/mixer.blood"

console.log(fade([{ name: "lead" }], 0.5)) // [{ name: "lead", volume: 0.5 }]

fade([{ name: "lead", volume: 3 }], 0.5)
// RangeError: Pass a valid Volume (`self >= 0.0 && self <= 1.0`) for argument `channels.0.volume`.
```

Use such a type in parameters, structs, enums, arrays, maps, options, defaults and constants. Blood also checks what a callback returns. JavaScript sees an ordinary number, and the declarations contain `export type Volume = number` with the rule in its comment. TypeScript itself does not check the rule. A `Vec<Volume>` is an array instead of a typed array, because Blood has to look at each number.

A rule can call your own functions, as in `where is_prime(self)`. If one of them traps, the call throws `ERR_BLOOD_TRAP`. The build refuses a rule on a `str`, a vector or another type with a rule, because Blood can only check those by trapping.

### Give an id a type of its own

In Blood, a struct around a number keeps two kinds of ids apart. Put `/// @js transparent` above the struct, and JavaScript only sees the number. The [example](../examples/orders.blood) has one type for orders and one for products.

```blood
/// The number of an order.
/// @js transparent
@derive(Copy, Eq)
pub struct OrderId { pub raw: u64 }

/// The number of a product.
/// @js transparent
@derive(Copy, Eq)
pub struct ProductId { pub raw: u64 }

/// The orders that contain a product.
pub fn containing(product: ProductId, orders: Vec<Order>) -> Vec<OrderId> {
```

```js
import { OrderId, containing } from "./examples/orders.blood"

const orders = [
  { id: OrderId.parse("#1042"), products: [7n, 8n] },
  { id: 1043n, products: [8n] },
]
console.log(containing(7n, orders)) // [1042n]
```

The struct needs exactly one field, which can have any type that fits into another struct, except a class. Everything else works as for the field alone, such as the checks of an argument. A `Vec<OrderId>` is an ordinary array instead of a typed array.

TypeScript gets `export type OrderId = bigint`, so it still accepts a product where a function expects an order. [Refine the type](#refine-a-typescript-type) of the field to tell them apart there too. A caller then needs a cast, or a function such as `OrderId.parse`.

```blood
pub struct OrderId {
    /// @js type bigint & { readonly kind: "order" }
    pub raw: u64,
}
```

### Check the conditions of a call

A rule looks at one number. For several arguments together, or for the state of an instance, use `requires` in Blood. The [example](../examples/budget.blood) never spends more than a project has.

```blood
/// Spend a part and return the rest.
pub fn Budget.spend(mut budget: Budget, amount: u64) -> u64
    requires budget.open
    requires amount > 0 && amount <= budget.left
    ensures { rest => rest == budget.left }
{
    budget.left -= amount
    budget.left
}
```

```js
import { Budget } from "./examples/budget.blood"

const budget = new Budget(500n)
console.log(budget.spend(200n)) // 300n
try {
  budget.spend(400n)
} catch (error) {
  console.log(error.code) // "ERR_BLOOD_REQUIRES"
  console.log(error.message)
  // "Call Budget.spend() only when `amount > 0 && amount <= budget.left`."
}
console.log(budget.left) // 300n
```

The binding asks Blood before the call and throws a `RangeError` with the first condition that does not hold. The function has not started by then, so the instance keeps its state and a WebAssembly module stays usable. An asynchronous call rejects with the same error. The declarations list the conditions in the comment of the function. A condition can use private functions and constants of the file, but Blood only lets it read. Blood checks it once more when the function starts, so a condition that walks through an array does so twice.

`ensures` states what the function itself promises. Breaking it is a mistake in the Blood code, so it arrives as `ERR_BLOOD_TRAP`.

### Pass a Date

JavaScript passes a `Date` for Blood's own `std.time.Timestamp`. The [date example](../examples/dates.blood) adds some days to one.

```blood
pub struct Trial {
    pub start: std.time.Timestamp
    pub end: std.time.Timestamp
}

/// A trial that lasts some days.
/// @js name=startTrial
pub fn start_trial(start: std.time.Timestamp, days: u16) -> Trial fails { std.Overflow } {
    Trial { start, end: std.time.add(start, std.time.seconds(days.to_i64() * 86400))? }
}
```

```js
import { startTrial } from "./examples/dates.blood"

const { end } = startTrial(new Date("2027-01-01T09:30:00Z"), 14)
console.log(end.toISOString()) // 2027-01-15T09:30:00.000Z
```

Blood counts nanoseconds in 64 bits, which reach from 1677 to 2262. Any other Date throws a `RangeError` before the call. A Date has no smaller unit than the millisecond, so results round down.

For the whole range of a Date, declare `/// @js date` above `pub struct JSDate { pub milliseconds: i64 }`. Use either type in parameters, results, optional fields, arrays and JavaScript callbacks.

```js
import { addMinutes, timestamp } from "./examples/dates.blood"

const start = new Date("1969-12-31T23:59:00Z")
console.log(timestamp(start)) // -60000n
console.log(addMinutes(start, 1).toISOString()) // 1970-01-01T00:00:00.000Z
```

Each input is read once, including when queueing worker calls. Results are fresh Date objects. A number or string throws `ERR_INVALID_ARG_TYPE`. An invalid Date throws `ERR_OUT_OF_RANGE`. A Blood return value beyond ±8,640,000,000,000,000 milliseconds throws `ERR_BLOOD_RESULT`.

### Pass a map or a set

The [collections example](../examples/collections.blood) takes a `Map<str, f64>` as a plain object and a `Set<str>` as a JavaScript `Set`.

```js
import { best, merge, tally } from "./examples/collections.blood"

console.log(tally(["b", "a", "b"])) // { b: 2, a: 1 }
console.log(best({ low: 0.5, high: 2.5 })) // high
console.log([...merge(new Set(["z", "b"]), new Set(["a"]))]) // ["a", "b", "z"]
```

A map takes `str` keys and any value that an [array](arrays.md) can hold, including another map. The binding reads each own enumerable string key once and ignores symbols. Every key in a result is an ordinary own property, even `__proto__`.

Pass a plain object. A JavaScript `Map`, a class instance or an array throws `ERR_INVALID_ARG_TYPE` because reading it by key would lose its contents. Use `Object.fromEntries(map)` to convert a `Map`.

A set holds scalars, strings or a fieldless enum. Put `@derive(std.Eq, std.Hash)` on that enum, or `@derive(std.Ord)` for a tree. Blood cannot derive them for a [type with a rule](#check-a-number-with-a-rule), so implement them there.

A `Map` or `Set` keeps insertion order until you call `remove` in Blood. JavaScript objects still list integer-like keys first. `std.BTreeMap` and `std.BTreeSet` return their entries sorted. Blood hashes `Map` and `Set` keys without a seed, so crafted input can make lookups slow. Use a tree for untrusted keys.

### Buffers and typed arrays

A `[f64]` parameter accepts a `Float64Array`, and `Vec<i64>` returns a `BigInt64Array`. A `[u8]` parameter also accepts a Node `Buffer`. A synchronous native free function with plain inputs reads a `[T]` view directly. For `Vec<T>` and present `Option<Vec<T>>` arguments it copies the selected range once into a private Blood vector. For workers, callbacks, methods and object arguments, the native adapter captures each owned vector before another argument can run JavaScript. It uses a temporary native copy if the Blood handle table is full. Borrowed slices in those calls and WebAssembly inputs still need a separate copy. Use `Vec<T>` for an owned copy in Blood. Pass `null` for a missing `Option<Vec<T>>` or a zero-length typed array for an empty vector. Typed arrays preserve their binary contents. Floating-point scalar arguments require finite values.

Use [`move bytes: Vec<u8>`](../examples/move.blood) when a function needs to edit, [store](#store-or-change-an-argument) or return a private copy. The adapter copies the selected range into a Blood vector and moves that vector into the function. The original JS view stays attached and unchanged. All numeric vector element types work. For example, `withFirst(Buffer.of(1, 2), 42)` returns a Buffer containing `42, 2`. Use a mutable slice to change the caller's storage.

For a large owned result, mark a free function with [`/// @js external`](../examples/owned.blood). Return `Vec<T>` or `Result<Vec<T>, str>` with any of the ten numeric element types. Node exposes nonempty `Vec<u8>` results as writable Buffers and other vectors as the corresponding typed array. For example, [`scale(Float64Array.of(-0.5, 21), 2)`](../examples/move.blood) returns a `Float64Array` containing `-1, 42`. Blood releases it when the last view goes away. This saves the copy from Blood to Node while Blood has a free handle. If all handles are busy, the adapter copies into independent native storage with the same transfer rules. An async call still copies its input, and WebAssembly still returns a fresh typed array.

Node cannot transfer this backing store to a worker. Use a plain vector result if you need transfers. To transfer a copy, use the matching constructor, for example `const copy = new Float64Array(result)` for `Vec<f64>` or `const copy = new Uint8Array(result)` for `Vec<u8>`. Send it with `worker.postMessage(copy, [copy.buffer])`. If the host disallows external buffers, remove the annotation and rebuild to resolve `ERR_BLOOD_EXTERNAL_BUFFER`.

For a read-heavy copy or range, [return an input-backed slice](../examples/snapshot.blood) with `/// @js external`. The nonempty result owns a writable Buffer or typed array with offset zero and the exact selected length. Changes to either side stay private. Copy it before transferring it to a worker.

```blood
/// @js external
pub fn range(bytes: [u8], start: u64, end: u64) -> [u8] {
    bytes[start..end]
}
```

On macOS a selection of at least 2 MiB can use copy-on-write for whole pages. Returning the Buffer can be much cheaper when JS only inspects part of it. A full scan or overwrite can pay the cost later. Smaller ranges and other platforms use an eager copy. WebAssembly always returns a new typed array.

If you plan to edit most of the result, use [`/// @js external eager`](../examples/eager.blood). It copies every selected byte before returning the writable Buffer or typed array. Both forms reject shared or detached inputs. Both require a matching numeric slice input. Use `external` alone for a vector.

```blood
/// @js external eager
pub fn copy(bytes: [u8]) -> [u8] { bytes }
```

From 8 MiB on macOS and Linux, an eager copy can use up to three threads, including the caller. They finish before the call continues. This can reduce elapsed time and consume more CPU. The call still blocks JavaScript by default. Smaller copies and other targets use a single copy. Run [the comparison](../bench/README.md#compare-eager-copies) on your deployment hardware.

With `--async range`, the adapter snapshots the input before queuing work. You can change or detach the original after the call. If Blood returns the whole private slice, Node takes its storage without a second copy. A subrange gets a separate snapshot of just those bytes. The same rule applies when a getter or callback can run JavaScript during a call.

A [slice result](../examples/slices.blood) can select a range of a matching input. The returned array owns its bytes. Synchronous native calls copy the result directly into JS storage. For other byte containers, the [view wrappers](../examples/views.blood) map `/// @js arraybuffer`, `/// @js dataview` and `/// @js clamped` to `ArrayBuffer`, `DataView` and `Uint8ClampedArray`. Each wrapper has one public `bytes: Vec<u8>` field. The adapter uses only the visible range. It initializes the private vector directly on plain synchronous calls and uses the same snapshot rules as other vectors for workers and calls that can reenter JavaScript. Shared and detached inputs are rejected.

```js
import { range } from "./examples/slices.blood"

const bytes = Buffer.from([0, 20, 22, 0])
const part = range(bytes, 1n, 3n)
bytes.fill(0)
console.log([...part]) // [20, 22]
```

### Reuse an output buffer

Use a [mutable slice](../examples/inplace.blood) such as `mut target: [u8]` when a caller can provide the destination. The native function writes directly into the selected bytes. WebAssembly copies changes back to the same view.

```js
import { copyInto, fill } from "./examples/inplace.blood"

const output = Buffer.alloc(4)
fill(output, 9)
copyInto(Buffer.from([20, 22]), output.subarray(1, 3))
console.log([...output]) // [9, 20, 22, 9]
```

Use synchronous free functions with only scalar and numeric slice arguments. The adapter rejects overlapping ranges if either range is mutable. Empty ranges and disjoint views of the same buffer are valid. Validation happens before any write. If Blood writes a value and then throws or traps, that write remains visible. See the [ownership decision](decisions.md#d027-let-a-synchronous-function-write-to-a-callers-typed-array).

### Fix the length of an array

Use `[T; N]` for data that always has the same length, such as a key, a point or a matrix. The [signing example](../examples/signing.blood) reads keys of 32 bytes and returns a signature of 64.

```blood
/// The public half of a key, which everyone can have.
pub fn publicKey(seed: [u8; 32]) -> [u8; 32] { std.crypto.ed25519_public(seed) }
```

```js
import { randomBytes } from "node:crypto"
import { fingerprint, publicKey, sign, verify } from "./examples/signing.blood"

const seed = randomBytes(32)
const message = Buffer.from("42 apples")
const signature = sign(seed, message)

console.log(signature.length, verify(publicKey(seed), message, signature)) // 64 true
console.log(fingerprint(publicKey(Buffer.alloc(32)))) // ["139e", "3940", "e64b", "5491"]
publicKey(Buffer.alloc(31)) // RangeError: Pass a Uint8Array with 32 elements for argument `seed`.
```

Another length throws before Blood runs, with the code `ERR_OUT_OF_RANGE`. Numbers use the same typed arrays as in a `Vec`, and other items an ordinary array. TypeScript declares a tuple such as `[string, string, string, string]` for up to 8 of them, and `string[]` beyond that. It cannot see the length of a typed array.

An array fits into options, records, maps, callbacks and workers like a `Vec`. Only [`@js external`](#buffers-and-typed-arrays) needs a vector. Blood keeps an array on the stack, so the build refuses one that can take more than 32 KB, such as `[f64; 5000]`. All arrays in one level of a [tree](#pass-a-tree) can take 512 bytes. Use a `Vec` for more.

### Use an enum at runtime

Put `/// @js enum` above a public fieldless enum to import its names as a frozen object. Use `/// @js enum number` for whole numbers that count from zero. Add `/// @js value=200` above a variant to choose its number. The variants after it count on from there. The [example](../examples/enums.blood) exports each form.

```blood
/// The HTTP status to answer with.
/// @js enum number
pub enum HttpStatus {
    /// @js value=200
    Ok,
    Created,
    Accepted,
    /// @js value=404
    NotFound,
}
```

```js
import { HttpStatus, Priority, Status, advance, high, httpStatus } from "./examples/enums.blood"

console.log(advance(Status.Waiting)) // "Ready"
console.log(Priority.High, high(Priority.High)) // 2 true
console.log(httpStatus(Status.Done), HttpStatus.Created) // 200 201
```

A number can be negative or hexadecimal, such as `0x1F`. Two variants cannot share one.

The generated TypeScript declarations use the same name for the object and its union of values. WebAssembly exposes the objects on the result of `instantiate()`. Values outside the declared choices throw. Reordering variants changes the numbers that you did not choose. [Rename the variants](#rename-a-type-a-field-or-a-variant) to choose other strings. Unmarked fieldless enums still accept their exact names as strings. Each module also needs a public function or an [exported constant](#export-a-constant).

### Export a constant

Put `/// @js const` above a public constant to export its value. Add `name=publicName` to rename it. The [example](../examples/constants.blood) exports a default page size and a limit beside the function that uses them.

```js
import { DEFAULT_SIZE, MAX_TOTAL, pageCount } from "./examples/constants.blood"

console.log(pageCount(41n, DEFAULT_SIZE)) // 3n
console.log(MAX_TOTAL) // 1099511627776n
```

Use a scalar, a [type with a rule](#check-a-number-with-a-rule), `str`, a fieldless enum or a [transparent struct](#give-an-id-a-type-of-its-own) around one of them. Blood computes the value, so it can depend on private constants. The addon reads it once when it loads and exports a read-only property. WebAssembly does the same in `instantiate()`. The other documentation lines appear in the generated types.

A public constant without the marker stays out of the JavaScript API. Return an array or a record from a function instead. Every importer would share one exported object, and any of them could change it.

### Keep functions beside their type

Declare a function under the name of a public struct, an enum or a [type with a rule](#check-a-number-with-a-rule). JavaScript finds it on an object with the same name. The [example](../examples/colors.blood) reads, mixes and writes colors.

```blood
pub struct Color { pub red: u8, pub green: u8, pub blue: u8 }

/// Read a color such as `#b91c1c`.
pub fn Color.parse(text: str) -> Option<Color> {
```

```js
import { Color } from "./examples/colors.blood"

const red = Color.parse("#b91c1c") // { red: 185, green: 28, blue: 28 }
const white = { red: 255, green: 255, blue: 255 }
console.log(Color.toHex(Color.mix(red, white))) // #dc8e8e
```

A color is an ordinary object, so pass it as an argument, as in `Color.toHex(red)`. Everything else works as in a free function, such as defaults, callbacks and `/// @js async name=publicName`. TypeScript declares both a type and a constant called `Color`. An enum with [`@js enum`](#use-an-enum-at-runtime) keeps its variants and its functions on one object, and `Object.keys` lists only the variants.

To group functions that have no type in common, declare an empty struct such as `pub struct Units {}`. A struct with a `Color.new` constructor or with `/// @js class` is a [class](#keep-state-in-blood) instead, unless it is [transparent](#give-an-id-a-type-of-its-own).

### Pass a union without tags

Use `/// @js union` on a data enum when each variant accepts a distinct JavaScript type. The [example](../examples/unions.blood) maps `Text(str)`, `Count(u32)`, `Enabled(bool)` and `Empty` to `string | number | boolean | null`.

```js
import { describeInput, toggle } from "./examples/unions.blood"

console.log(describeInput(42)) // "42"
console.log(toggle(true)) // false
console.log(toggle(null)) // 0
```

The binding checks the selected variant and preserves its normal range and shape checks. One fieldless case can represent `null`. A record, tuple, typed array or Date uses the object case. Keep explicit tags if two variants share a type, such as `i32` and `f64`, or if a case itself accepts several types. Ambiguous declarations fail before compilation.

### Pass a record

Try [records.blood](../examples/records.blood) with the development hook.

```js
import { describe, divide, summarize } from "./examples/records.blood"

const reading = {
  station: "Adama",
  unit: "Celsius",
  values: Float64Array.of(24.5, 23.1),
  note: null,
}
console.log(describe(reading)) // ["Adama", 2n]
console.log(divide(84, 2)) // 42
console.log(summarize({ tag: "Update", value: reading })) // { tag: "Message", value: "Adama" }
```

By default, if any variant carries data, pass an object with its exact `tag`. For `Message(str)`, pass a string as `value`. For `Sample(u64, f64)`, pass a tuple such as `[1n, 24.5]`. Named fields use an object, as in `{ tag: "Batch", value: { label: "A", values: Int16Array.of(1, 2) } }`. Omit `value` for `{ tag: "Idle" }`. TypeScript narrows `value` when you check `tag`. Borrowed payloads are unsupported.

### Put the tag beside the fields

Put `/// @js tag=type` above an enum to keep the tag and the fields in one object. The [example](../examples/drawing.blood) uses this form for the shapes of a drawing.

```blood
/// A shape on a drawing.
/// @js tag=type case=lowercase
pub enum Shape {
    /// A circle around its center.
    Circle { x: f64, y: f64, radius: f64 },
    /// A rectangle, measured from its top left corner.
    Rect { x: f64, y: f64, width: f64, height: f64 },
}
```

```js
import { bounds, svg } from "./examples/drawing.blood"

const circle = { type: "circle", x: 10, y: 10, radius: 4 }
console.log(bounds(circle)) // { type: "rect", x: 6, y: 6, width: 8, height: 8 }
console.log(svg([circle])) // An image with one circle
```

TypeScript narrows the object when you check `type`. The setting `case=lowercase` [converts the variants](#rename-a-type-a-field-or-a-variant). Choose any property for the tag, such as `kind` or `@type`. A variant without data becomes an object with only the tag. Data in parentheses has no names, so it stays in `value`. For example, `Message(str)` becomes `{ type: "Message", value: "hi" }`. The build stops if a field has the same name as the tag.

### Pass a tree

A record or an enum can contain its own type, as in [outline.blood](../examples/outline.blood).

```blood
/// A heading of a page, with the headings below it.
pub struct Section {
    pub title: str,
    pub children: Vec<Section> = [],
}

/// Find the headings of a Markdown text.
pub fn outline(markdown: str) -> Vec<Section> { … }

/// Write the sections as a nested Markdown list.
pub fn contents(sections: Vec<Section>, indent: str = "") -> str { … }
```

```js
outline("# Guide\n## Install") // [{ title: "Guide", children: [{ title: "Install", children: [] }] }]
contents([{ title: "Home", children: [{ title: "News" }] }]) // "- Home\n  - News\n"
```

TypeScript gets the same nested type. In a record, put the type into an `Option`, a `Vec` or a map, because a value would otherwise have no end. An enum can also use its type directly in one of several variants, such as `Add { left: Expr, right: Expr }`. Two types can contain each other.

Blood code often puts the rest of a tree into a `Box`. JavaScript only sees what is inside. The [example](../examples/causes.blood) chains a failure to its cause.

```blood
/// Something that went wrong, and what caused it.
pub struct Failure {
    pub message: str,
    pub cause: Option<Box<Failure>> = .None,
}
```

```js
explain({ message: "Cannot start", cause: { message: "No disk" } }) // "Cannot start: No disk"
trace("Cannot start: No disk") // { message: "Cannot start", cause: { message: "No disk", cause: null } }
```

A value can have 512 levels. Each object and array is one level, so 256 sections can lie inside each other. A deeper argument throws a `RangeError` with the code `ERR_OUT_OF_RANGE` before Blood runs, and so does an object that contains itself. A deeper result throws `ERR_BLOOD_RESULT`. Every call copies the entire tree. Keep a large one in [a class](#keep-state-in-blood), and return the parts that JavaScript needs.

### Give each failure a code

Return `Result<T, str>` to throw the text as the message of an error. Its `code` is always `ERR_BLOOD_RESULT`. To let JavaScript tell failures apart, put `/// @js error` above a public enum and fail with one of its variants, as in [errors.blood](../examples/errors.blood).

```blood
/// Why an order is refused.
/// @js error
pub enum OrderError {
    /// The order has no items.
    Empty,
    /// The order has more items than the stock.
    OutOfStock { left: u32 },
}

pub fn reserve(stock: u32, count: u32) -> u32 fails { OrderError } {
    if count == 0 { fail .Empty }
    if count > stock { fail .OutOfStock { left: stock } }
    stock - count
}
```

```js
import { reserve } from "./examples/errors.blood"

try {
  reserve(3, 5)
} catch (error) {
  console.log(error.code, error.value) // OutOfStock { left: 3 }
  console.log(error.message) // Only 3 items are left.
}
```

The `code` is the name of the variant. Use `/// @js error case=SCREAMING_SNAKE_CASE` for codes such as `OUT_OF_STOCK`, or [rename one variant](#rename-a-type-a-field-or-a-variant). The `value` holds its data, in the same form as the `value` of a tagged union. Blood's `Show` writes the message, so implement it for your own words or derive it. `Result<T, OrderError>` throws the same error as `fails { OrderError }`. Functions, methods, constructors and iterators can fail this way, and an async call rejects.

JavaScript gets a plain `Error`. Write `/// @js error=RangeError` above the enum to throw another class, or above a variant to choose one for that failure alone. The classes are `Error`, `TypeError`, `RangeError` and `SyntaxError`. The `code` and the `value` stay the same.

```blood
/// Why a quantity is refused.
/// @js error=RangeError
pub enum QuantityError {
    /// The text is not a number.
    /// @js error=SyntaxError
    Malformed,
    /// An order has at most 99 of one item.
    TooMany,
}
```

```js
import { quantity } from "./examples/errors.blood"

quantity("7") // 7
quantity("100") // RangeError: Order at most 99 of one item.
quantity("ten") // SyntaxError: Write the quantity in digits.
```

TypeScript does not know what a function throws. The declarations export `OrderError` and name it in a `@throws` tag. Write `const { code, value } = error as OrderError` in the `catch` block, and a check of `code` narrows `value`.

Without the marker, a public struct or enum with `Show` is still a valid error type and keeps the code `ERR_BLOOD_RESULT`. So are the errors of Blood's library and of other packages, such as `std.json.Bad`. An enum with the marker cannot be a parameter or part of a result. Either failure leaves a WebAssembly instance usable. A trap closes that instance.

The errors of the system have the code that Node uses for the same failure. A `std.sys.IoError` for a missing file arrives with the `code` `ENOENT` and its `path`, as from `node:fs`. A `std.sys.DnsError` has a `hostname`, and a `std.os.Errno` only the code. A failure that Blood cannot name keeps `ERR_BLOOD_RESULT`. In TypeScript, use `error as NodeJS.ErrnoException`.

A `fails` clause can name several types, as in `fails { std.sys.IoError, Malformed }`. JavaScript gets the one that occurs, in the form that this type has on its own. Only one of the types can be closed to the bridge, such as a struct with private fields or a type from a package outside the workspace. The build names a second one.

### Call JavaScript from Blood

[callbacks.blood](../examples/callbacks.blood) takes a borrowed function such as `transform: i32 -> i32`.

```js
import { twice, decorate, transform_bytes } from "./examples/callbacks.blood"

console.log(twice(40, (n) => n + 1)) // 42
console.log(decorate("item", (text, i) => text + i)) // "item12"
const bytes = transform_bytes(Uint8Array.of(1, 2, 3), (chunk) => chunk.subarray(1))
```

A callback takes and returns the same values as an exported function, including records, unions, tuples, options, maps and arrays. Here `plan(paths: Vec<str>, choose: Candidate -> Choice)` describes each file in a record, and the reply is a variant of `Choice`.

```js
import { plan } from "./examples/callbacks.blood"

const names = plan(["a.txt", "b.tmp", "c.md"], ({ path, total }) => {
  if (path.endsWith(".tmp")) return { tag: "Skip" }
  if (path.endsWith(".md")) return { tag: "Rename", value: { to: `${total}.md` } }
  return { tag: "Keep" }
})
console.log(names) // ["a.txt", "3.md"]
```

Each value is copied. The addon checks the reply and names the wrong part, such as `callback result.value.to`. A reply can leave out [fields that have a default](#leave-out-a-value-that-has-a-default). Class instances, other functions and `FilePath` cannot cross a callback.

If the callback throws, the caller gets the original exception. Write [`fails E`](#let-a-callback-throw) behind its type if that can happen. Without it, Blood stops inside the function and never frees its local values. The instances of the call are closed, and so is a WebAssembly instance. Use a separate WebAssembly instance for nested calls. Return the answer synchronously unless the function uses `@js await`.

You can select a callback-taking function with `--async`. The Blood call runs in Node's pool. Each callback runs on the JS thread that started the call, in order. The worker waits for each reply. Choose coarse-grained callbacks to avoid a round trip for every element, or let Blood [go on without waiting](#report-progress-without-waiting).

```sh
node dist/cli.js build examples/callbacks.blood --async twice -o .blood-js/callbacks
```

```js
import { twice } from "./.blood-js/callbacks/index.js"

console.log(await twice(40, (n) => n + 1)) // 42
```

Throwing rejects the current Promise with the original exception. Aborting suppresses later callbacks.

### Let a callback throw

Put `fails E` behind the type of a callback, as Blood's own library does, and an exception becomes an ordinary failure in Blood. Pass it on with `?`, and JavaScript gets the same exception back. The [example](../examples/ledger.blood) adds up prices that JavaScript looks up.

```blood
pub fn Ledger.add(mut ledger: Ledger, things: Vec<str>, find: str -> u64 fails E) fails E {
    let sum = 0
    for thing in things { sum += find(thing)? }
    ledger.total += sum
}
```

```js
import { Ledger } from "./examples/ledger.blood"

const prices = new Map([
  ["tea", 3n],
  ["bread", 2n],
])
function find(thing) {
  if (!prices.has(thing)) throw new RangeError(`No price for ${thing}.`)
  return prices.get(thing)
}

const ledger = new Ledger()
ledger.add(["tea", "bread"], find)
try {
  ledger.add(["tea", "milk"], find)
} catch (error) {
  console.log(error.message) // No price for milk.
}
console.log(ledger.total) // 5n
```

Blood leaves the function as after any other failure. It runs each `defer` and frees the local values, and every instance stays usable. A reply of the wrong type and a rejected Promise count as an exception too. Blood cannot look into the exception or catch it. Use a [`Result`](#handle-an-exception-in-blood) for that. If a `defer` calls JavaScript and that throws as well, the caller gets the first exception.

The function can also have errors of its own, as in `fails { OutOfStock, E }` or with a `Result`.

### Handle an exception in Blood

Let the callback return a `Result` with a `str` as its error, and Blood gets the message of the exception instead. JavaScript still returns the plain value or throws.

```blood
pub fn Ledger.add_known(mut ledger: Ledger, things: Vec<str>, find: str -> Result<u64, str>) -> Vec<str> {
    let problems: Vec<str> = []
    for thing in things {
        match find(thing) {
            .Ok(price) => ledger.total += price,
            .Err(message) => problems.push(message),
        }
    }
    problems
}
```

```js
console.log(ledger.add_known(["tea", "milk"], find)) // ["No price for milk."]
console.log(ledger.total) // 8n
```

Blood gets the `message` of an error and the text of any other value. A reply of the wrong type and a rejected Promise have a message too. An aborted call no longer runs its callbacks. Blood then gets a message for each of them and ends on its own, so its instances stay usable. Limit how often you try again, because such a call never succeeds. Use `fails E` if the caller needs the exception itself.

### Await JavaScript from Blood

Use `/// @js await` on a worker-compatible function or method with callbacks. The [example](../examples/await.blood) invokes the same callback twice. Each call waits for the previous result.

```js
import { applyTwice } from "./examples/await.blood"

const answer = await applyTwice(40, async (n) => n + 1)
console.log(answer) // 42
```

This Node-only export accepts an immediate value or a Promise. It runs Blood on a dedicated native thread so a callback can use Node's worker pool for I/O. Each outstanding call uses a thread. Limit concurrent calls and pass an `AbortSignal` as the last argument for work that might never settle. Aborting detaches a pending reply and suppresses later callbacks. Cancel any underlying JavaScript I/O separately. A rejected callback rejects the outer Promise with the same reason, and [`fails E`](#let-a-callback-throw) lets Blood clean up before that. A callback that returns the enclosing call directly rejects with `ERR_BLOOD_CALLBACK_CYCLE`. An indirect cycle can still hang, so make sure the callback can finish independently.

### Report progress without waiting

A worker waits for each callback, even for one that returns nothing. Write `queue` behind `@js async` or `@js await`, and Blood goes on at once. The [example](../examples/grep.blood) reports each line of a file that contains a text.

```blood
/// Report each line of a file that contains the text, and return the number of lines.
/// @js async queue
pub fn grep(path: str, text: str, found: Match -> () fails E) -> u32
    needs { std.sys.Fs } fails { std.sys.IoError, std.io.TooLong, Malformed, E } {
    let reader = std.io.FdLineReader.new(std.sys.Fs.open(path, .Read)?, path, .{})
    defer std.io.FdLineReader.close_quiet(move reader)
    let line = 0u32
    while reader.next_line()? is .Some(content) {
        line += 1
        if content.contains(text) { found(Match { line, text: content })? }
    }
    line
}
```

```js
import { grep } from "./examples/grep.blood"

const lines = await grep("LICENSE", "Labs", ({ line, text }) => {
  console.log(line, text) // 3 Copyright (c) 2026 Farming Labs
})
console.log(lines) // 21
```

JavaScript gets a copy of the arguments and runs the calls in order. Timers and other events can run between two of them. The Promise settles after the last one. With `@js await`, each call also waits for the Promise of the one before, while Blood works ahead.

- A callback that returns a value still makes Blood wait, behind the calls in the queue. So does a [`Result`](#handle-an-exception-in-blood).
- The queue holds about 1 MB. If JavaScript falls behind, Blood waits until half of it is free.
- The first exception rejects the Promise and drops the rest of the queue. Blood can be far ahead by then. It stops at its next call, and [`fails E`](#let-a-callback-throw) lets it clean up first.
- Aborting the call drops the rest as well.

### Pass strings and file paths

Ordinary `str` uses UTF-8. The [text example](../examples/text.blood) declares three wrappers for calls that need different conversions.

| Declaration                        | JS input                                          | What Blood receives |
| ---------------------------------- | ------------------------------------------------- | ------------------- |
| `/// @js latin1` on `Latin1String` | A string with code units up to 255                | `bytes: Vec<u8>`    |
| `/// @js utf16` on `UTF16String`   | A string, including unpaired surrogates           | `units: Vec<u16>`   |
| `/// @js path` on `FilePath`       | A string, UTF-8 `Uint8Array` or local `file:` URL | `text: str`         |

Each wrapper returns a JS string. The generator checks the public field and wrapper name. Use `FilePath` as a direct parameter or return type. Paths reject embedded NULs in the input. Converting a path grants no filesystem access. Use [`std.sys.Fs`](#use-files-the-clock-and-other-services) to open the file.

```js
import { file, units } from "./examples/text.blood"

console.log(file(new URL("file:///a%20b"))) // /a b
console.log([...units("海")]) // [28023]
```

### Use files, the clock and other services

Blood reaches the system through services. A public function names the ones it uses in `needs`, and the addon provides them during the call, as in [files.blood](../examples/files.blood).

```blood
/// Count the lines of a text file.
/// @js async name=countLines
pub fn count_lines(file: FilePath) -> u32 needs { std.sys.Fs } fails { std.sys.IoError } {
    let lines = 0u32
    for byte in std.sys.Fs.read(file.text)? {
        if byte == 10u8 { lines += 1 }
    }
    lines
}
```

```js
import { countLines } from "./examples/files.blood"

console.log(await countLines("LICENSE")) // 21
try {
  await countLines("none.txt")
} catch (error) {
  console.log(error.code, error.path) // ENOENT none.txt
}
```

| Service                       | Use it for                                             | Capability   |
| ----------------------------- | ------------------------------------------------------ | ------------ |
| `std.sys.Fs`                  | Files and folders                                      | `.Fs`        |
| `std.sys.Clock`               | The time and pauses                                    | `.Clock`     |
| `std.sys.Random`              | Random bytes                                           | `.Random`    |
| `std.sys.Env`                 | Environment variables and the host name                | `.Env`       |
| `std.sys.Stdio`               | Standard input, output and errors                      | `.Stdio`     |
| `std.sys.Tty`                 | The size and mode of a terminal                        | `.Tty`       |
| `std.sys.Process`             | Other programs                                         | `.Process`   |
| `std.sys.Net`, `std.sys.Unix` | Sockets                                                | `.Net`       |
| `std.sys.Dns`                 | The addresses of a host                                | `.Net`       |
| `std.sys.TlsRoots`            | The root certificates of the system                    | `.Fs`        |
| `std.sys.Poll`                | Waiting for several sockets at once                    | None         |
| `std.tasks.Tasks`             | [Parallel work](concurrency.md) with `@js async tasks` | `.Scheduler` |

A file on its own needs nothing else. A [package](projects.md#resolution-and-permissions) also lists each capability in its `caps`, and the build names a missing one.

- A call occupies its thread while it reads, sleeps or waits. Use `@js async` for everything that can take long, so that JavaScript keeps running.
- `std.sys.Stdio` uses the streams of the process. Its output does not pass through `process.stdout`.
- A failure has [the code that Node gives it](#give-each-failure-a-code).
- Keep an open file or socket between calls in [a class that closes it](#close-a-resource).
- Provide your own services inside the function. Their layers can use the services from this table.
- Node handles the signals of the process, so the builder refuses `std.sys.Signals`.
- WebAssembly has none of these services, and `buildWasm` refuses such a function.

### Read JSON and ordinary arrays

[json.blood](../examples/json.blood) uses Blood's `std.json.Value` to inspect a nested JS value, `Vec<str>` for a string array and `Vec<bool>` for a boolean array. Nest vectors of these three types up to 31 levels. For example, `Vec<Vec<str>>` maps to `string[][]` and `Vec<std.json.Value>` accepts mixed JSON elements.

```js
import { count, flags, groups, labels, matrix } from "./examples/json.blood"

console.log(count({ city: "Addis Ababa", online: true })) // 2n
console.log(labels(["a", "b"])) // ["a", "b"]
console.log(flags([true, false])) // [true, false]
console.log(matrix([["a", "b"], []])) // [["a", "b"], []]
console.log(groups([null, "x", 42])) // [null, "x", 42]
```

For JSON, the adapter serializes once on the caller's thread. Getters and `toJSON` can run. Pass plain JSON data with finite numbers. Cycles, unsupported values, sparse arrays and elements of the wrong type or depth throw. JSON copies values and follows JavaScript number precision and enumerable string keys. For object identity, use `JSValue`.

[Arrays of records and typed rows](arrays.md) preserve 64-bit integers and typed array elements. For example, `Vec<Vec<i64>>` accepts a `BigInt64Array[]` with rows of different lengths. [Event arrays](../examples/events.blood) can contain tagged values, tuples or nullable elements.

```js
import { rows } from "./examples/arrays.blood"
import { events } from "./examples/events.blood"

rows([BigInt64Array.of(-1n, 2n), new BigInt64Array()])
events([{ tag: "Idle" }, { tag: "Sample", value: [42n, 0.25] }])
```

### Pass a JavaScript value through Blood

[objects.blood](../examples/objects.blood) declares a `JSValue` with `/// @js opaque`. Blood can select a value or pass it back to a JavaScript callback without copying its properties.

```js
import { project } from "./examples/objects.blood"

const obj = { name: Symbol() }
console.log(project(obj, (value, key) => value[key]) === obj.name) // true
```

TypeScript exposes these values as `unknown`. Narrow them before reading properties. The slot is valid only during that invocation. Fabricated or stale slots throw `ERR_BLOOD_VALUE`. Use a typed record for fields Blood needs to read directly.

For a stricter contract, use [typed slots](typed-values.md) for symbols, arbitrary-size `bigint` values, objects, the current global, `null` or `undefined`. To keep a JS value across calls, hold a [reference](references.md) and release it with `disposeReference`. To keep Blood state behind a JS handle, use a [typed external](externals.md). Treat native handles as opaque and pass them only to the originating addon.

### Process a stream

Use [`@farming-labs/blood-js/streams`](streams.md) to map chunks with a synchronous or asynchronous export, pipe through a transform or consume a callback as a readable stream. The [working example](../examples/streams.mjs) waits for demand before requesting more data.

```js
import { mapStream } from "@farming-labs/blood-js/streams"
import { sum } from "./examples/math.blood"

for await (const total of mapStream({ source: [Uint8Array.of(20, 22)], map: sum })) {
  console.log(total) // 42n
}
```

### Keep state in Blood

A public struct with a public `Type.new` function returning that struct becomes a JavaScript class. A method takes an instance as its first argument. Use `mut` for a method that changes state. Other functions on that type become static methods. See [counter.blood](../examples/counter.blood).

```js
import { Counter } from "./examples/counter.blood"

const count = new Counter(20)
try {
  console.log(count.add(22)) // 42
  count.current = 0
  console.log(count.isZero) // true
  console.log(Counter.limit()) // 100
} finally {
  count.dispose()
}
```

Use `node --import @farming-labs/blood-js/register` for this source import. The raw addon, packaged loaders and browser bindings expose the same class. Private fields stay in Blood. Instance methods are synchronous by default and cannot reenter the same instance. Use a separate public record for data that JavaScript reads directly.

A [static method](../examples/static.blood) that takes and returns ordinary values can run on a worker. Use `/// @js async` or select its public name with `--async Total.sumValues` or `async: ["Total.sumValues"]`. The method accepts the same optional final `AbortSignal` as a free function. Use `/// @js await` to wait for a JavaScript callback.

```js
import { Total } from "./examples/static.blood"

const sum = await Total.sumValues(Int32Array.of(20, 22))
console.log(await Total.transform(sum, async (n) => n * 2)) // 84
```

Constructors and property accessors stay synchronous. A constructor can return the class directly, return `Result<Score, str>` as in [Score](../examples/constructors.blood), or declare one `fails` type. The same choices apply to external constructors. Declared failures throw `ERR_BLOOD_RESULT` without creating a handle. Existing instances remain usable and you can retry with different arguments.

Any function or method can return an instance of an exported class. `Option<Version>` returns an instance or `null`, and a `Result` can report a failure. The [example](../examples/instances.blood) reads a release number and finds the releases that stay compatible with it.

```js
import { parseVersion } from "./examples/instances.blood"

using version = parseVersion("1.4.2")
using range = version.compatible()
console.log(range.text) // ^1.4.2
console.log(parseVersion("1.4")) // null
```

Each result owns separate state, even after you dispose of the instance it came from. The binding uses the value returned by Blood without running `new` again. On Node versions without `using`, call `dispose()` in a `finally` block. For an [external](externals.md), pass each returned handle to its factory's `dispose` method.

A result can also contain instances in an array, a record, a tuple, a map or an enum. Each one is separate, so disposing of one leaves the others usable.

```js
import { findVersions } from "./examples/instances.blood"

const found = findVersions("We support 1.10.0 and 1.4.2")
found.sort((a, b) => a.compare(b))
console.log(found.map((version) => version.text)) // ["1.4.2", "1.10.0"]
```

Functions, methods and constructors can also take instances. Blood borrows each one for the call and you keep ownership.

```js
import { newest, parseVersion, Range } from "./examples/instances.blood"

using range = new Range("1.4.2")
using installed = parseVersion("1.9.0")
console.log(range.includes(installed)) // true
console.log(newest(installed, null).text) // 1.9.0
```

Declare `mut key: Key` for a parameter that changes its instance. The call rejects the same instance as another argument or the receiver. Parameters that only read an instance can share one. An `Option<Version>` parameter accepts `null` and is read-only. Any other value, including an instance from another addon or WebAssembly module, throws `ERR_INVALID_ARG_TYPE`.

Pass each instance as a parameter of its own. Blood only borrows its arguments, so an array or a record that you pass cannot contain one. Callbacks and properties cannot use instances.

Mark a struct with `/// @js class` when only Blood should create its instances. It then needs no `Type.new`. In the [example](../examples/search.blood), each search returns a `Matches` instance that remembers its position.

```js
import { Index } from "./examples/search.blood"

using index = new Index("to be or not to be")
using found = index.find("be")
console.log(found.count) // 2
console.log([...found]) // [3, 16]
```

`new Matches()` throws `ERR_BLOOD_CONSTRUCTOR` and TypeScript rejects it. `instanceof Matches` works as usual. At least one public function must return the class. A struct marked `portable` or `external` can leave out its constructor in the same way.

Mark an instance method with `/// @js get name=current` to expose a property. The getter takes only its receiver and returns a value. Optionally pair it with `/// @js set name=current` on a method with a mutable receiver, one argument of the same type and no return value. A getter alone creates a read-only property. The methods in [counter.blood](../examples/counter.blood) implement `current` and `isZero`.

Mark a method that returns nothing with `/// @js this`, and JavaScript gets the instance back. This lets you chain calls. The [example](../examples/table.blood) builds a Markdown table.

```js
import { Table } from "./examples/table.blood"

const table = new Table(["Package", "Tests"]).row(["core", "312"]).row(["cli", "48"])
console.log(`${table}`)
// | Package | Tests |
// | --- | --- |
// | core | 312 |
// | cli | 48 |
```

The method can still fail with a `Result<(), str>` or a `fails` error, which ends the chain. On a worker, its Promise resolves with the instance. TypeScript declares the result as `this`, so a subclass keeps its own methods.

Use `dispose()` or a `using` declaration where supported. It can also [close a file](#close-a-resource) that the instance holds. Repeated disposal is safe. A later method call throws `ERR_BLOOD_DISPOSED`. Garbage collection is a backup for unreferenced instances. Only memory limits how many instances can exist at once.

A native call that traps or lets a JavaScript exception escape closes its receiver and every instance among its arguments. Catch the original error and construct new ones. Blood cannot free the interrupted state, so that memory stays in use until the process exits. Declare a `Result` or `fails` error for a failure you expect, which leaves each instance usable. A WebAssembly trap closes the entire WebAssembly instance.

### Give an instance to Blood

Put `move` in front of an instance if the function needs its state for good. The call then disposes of the instance. The [example](../examples/playlist.blood) joins two playlists without a copy of their songs.

```blood
pub fn Playlist.append(mut list: Playlist, move other: Playlist) {
    for song in move other.songs { list.songs.push(move song) }
}

pub fn Playlist.finish(move list: Playlist) -> Vec<Song> { list.songs }
```

```js
import { Playlist } from "./examples/playlist.blood"

const list = new Playlist([{ title: "Tizita", seconds: 254 }])
const other = new Playlist([{ title: "Ambassel", seconds: 301 }])
list.append(other)
console.log(list.finish().length) // 2
console.log(other.titles) // throws ERR_BLOOD_DISPOSED
```

This works for a receiver, a parameter and an `Option` of a class. The call rejects an instance that another argument already uses. A wrong argument, a broken [condition](#check-the-conditions-of-a-call) or an already aborted signal leaves the instance usable, because the function never ran. An error from the function does not. The declarations say which calls dispose of an instance. A property, an iterator and a method with `@js this` need the instance afterwards, so the build refuses `move` there.

### Close a resource

Blood never drops a `linear` value on its own, because it stands for something that has to end, such as the open file in a `std.os.Fd`. Keep one in a `pub linear struct`, and put `/// @js dispose` above the function that ends it. The [example](../examples/lines.blood) reads a text file line by line.

```blood
pub linear struct LineReader { priv lines: std.io.FdLineReader }

/// Close the file.
/// @js dispose
pub fn LineReader.close(move reader: LineReader) needs { std.sys.Fs } fails { std.sys.IoError } {
    let LineReader { lines } = move reader
    lines.close()?
}
```

```js
import { LineReader } from "./examples/lines.blood"

using reader = new LineReader("LICENSE")
console.log(reader.next().value) // MIT License
console.log([...reader].length) // 20
```

`dispose()` and `using` call this function, whatever its name in Blood. It takes only the instance, returns nothing and can fail with a `fails` clause or a `Result<(), E>`. `dispose()` throws that error, and the instance has ended all the same. An ordinary struct can have such a function too.

End each instance yourself. The garbage collector and the end of a thread or process also call the function, but late, and nobody sees its error. Nothing calls it after a crash or after `process.exit()` on the main thread. A trap, or an exception from a callback without [`fails E`](#let-a-callback-throw), loses the resource along with the state, so it stays open until the process exits.

Other functions can take and return these instances like any others, also [on a worker](#run-class-methods-on-a-worker). Only a map, an array of a fixed length and a type that contains itself cannot hold one, because Blood cannot take a linear value out of them. Return a `Vec` instead.

### Run class methods on a worker

Mark a public struct with `/// @js portable`. Blood checks that the stored state implements `std.Portable` and can move between threads. Select individual methods and factories with `/// @js async`, `/// @js await` for Promise callbacks, or a qualified name such as `--async Accumulator.add`. A worker can take and return instances of any portable class, also in a free function. A [working example](../examples/portable.blood) uses a factory, a mutable method and a callback.

```js
import { Accumulator } from "./examples/portable.blood"

const total = await Accumulator.load(20)
try {
  await total.add(1)
  console.log(await total.update(async (n) => n * 2)) // 42
} finally {
  total.dispose()
}
```

Each instance allows one operation at a time, as a receiver or as an argument. Wait for the Promise before reading properties, running another method, passing the instance to another call or disposing of it. Overlap raises `ERR_BLOOD_BUSY`. Other instances can run at the same time. The binding reserves each instance before it reads the arguments that follow. A conversion error, an already aborted signal or a declared Blood failure releases them without discarding the state.

Aborting an active call rejects its Promise immediately. The instances stay busy until the native job finishes and any mutations can still take effect. A trap closes every instance of the call, and so does an exception from a callback without [`fails E`](#let-a-callback-throw). Create new ones to continue. WebAssembly calls stay synchronous and reject worker annotations at build time.

### Loop over an instance

Mark a method with `/// @js iterator` to use its class in a `for...of` loop. The method takes only its receiver and returns `Option<T>`. A missing value ends the loop. Each item can also be an instance of another class. The [example](../examples/iterators.blood) visits prime numbers.

```js
import { Batches, Primes } from "./examples/iterators.blood"

console.log([...new Primes(20)]) // [2, 3, 5, 7, 11, 13, 17, 19]
console.log(new Primes(100).take(3).toArray()) // [2, 3, 5]

let count = 0
for await (const batch of new Batches(100_000, 1000)) count += batch.length
console.log(count) // 9592
```

JavaScript calls the method `next`, whatever its name in Blood. An instance is its own iterator and keeps one position, like a generator. Leaving a loop early keeps that position, so a second loop continues from there. Create another instance to start over. A `Result<Option<T>, str>` can report a failure, which throws from the loop and leaves the instance usable.

Use `/// @js async iterator` on a [portable class](#run-class-methods-on-a-worker) to run each step on a worker and loop with `for await`. Wait for one step before you request the next. Node's `Readable.from()` also accepts the instance. Each step crosses into Blood once, so return a vector of several items when each one is cheap to compute.

A synchronous iterator inherits from JavaScript's `Iterator`, with helpers such as `map`, `filter` and `take` where the runtime has them. Its declaration needs TypeScript 5.6 or later. Use `name=` to rename a method of your own that has the same name as a helper.

## Vite server imports

Install Vite 8.4.6 or a compatible 8.x release. Use the plugin in a Node SSR project.

```js
import { defineConfig } from "vite"
import { blood } from "@farming-labs/blood-js/vite"

export default defineConfig({ plugins: [blood()] })
```

Server modules can import `./math.blood`. During development a successful rebuild replaces the previous loaded addon for that source. A failed compile leaves the last good build intact. Functions you already hold keep their original behavior. The plugin removes old files and Node cache entries on replacement and cleans up pending builds when the server closes. Restart Node to reclaim mapped native code.

Production builds optimize by default. Use `/// @js async` on individual functions when modules have different exports. The optional `blood({ async: ["sum"] })` requires each imported module to export `sum`. Keep the full server output tree when deploying, including files beside dynamic chunks. Client and web worker builds reject native imports.

## Browser WebAssembly

The generated module exports the instance type as `Bindings`. If your Blood API already exports a type named `Bindings`, the instance type is `$Bindings`. You can always infer it with `Awaited<ReturnType<typeof instantiate>>`.

Use a Clang build with the WebAssembly backend and `wasm-ld`. See [toolchain setup](deployment.md). Build this target explicitly.

```sh
node dist/cli.js build examples/math.blood --wasm --release -o .blood-js/web
```

Serve the complete generated directory and import its ES module from a browser.

```js
import { instantiate, url } from "./web/index.js"

const response = await fetch(url)
if (!response.ok) throw new Error(`Cannot load ${url} (${response.status}).`)
const math = await instantiate(await response.arrayBuffer())
console.log(math.add(20, 22))
```

The programmatic equivalent is `buildWasm({ entry, outDir, release: true })`. Calls are synchronous after initialization. `--async` requires Node. A WebAssembly trap closes that instance. Call `instantiate` again with the original bytes to recover.
