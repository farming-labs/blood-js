# Stream Blood values

**Apply a compiled function to one chunk at a time with `@farming-labs/blood-js/streams`.**

JavaScript owns the stream. A unary Blood function receives one value per read. A typed array counts as one chunk, so your code can process a large file without collecting it in memory. Both native addons and WebAssembly can transform chunks. A native producer can also wait for the reader to request the next item.

Run `pnpm build` and then `node --import @farming-labs/blood-js/register examples/streams.mjs` to try the [complete example](../examples/streams.mjs).

## Map input

Build the [math example](../examples/math.blood) with `node dist/cli.js build examples/math.blood --async sum -o .blood-js/math`.

```js
import { mapStream } from "@farming-labs/blood-js/streams"
import { sum } from "./.blood-js/math/index.js"

const source = [Uint8Array.of(40, 2), Uint8Array.of(1, 2)]
const totals = mapStream({ source, task: sum })
for await (const total of totals) console.log(total)
```

Use `map` for a one-argument function. Use `task` for an async export with a final `AbortSignal`. Choose exactly one. Both forms await results and preserve chunk order. Pass `signal` alongside either option to abort the operation. A running native function may finish after cancellation. Its result is discarded.

`source` can be a readable Web Stream, a Node readable, an async iterable or an iterable. The returned Web Stream pulls one item at a time. A source can have its own internal buffers. Cancel the output if you stop early. Cancellation calls the input reader's `cancel` or the iterator's `return`. It also destroys a pending Node readable. An iterator that does asynchronous I/O is responsible for interrupting it.

## Pipe a transform

```js
import { createTransformStream } from "@farming-labs/blood-js/streams"
import { greet } from "./.blood-js/math/index.js"

const names = ReadableStream.from(["Ada", "Alex"])
const greetings = names.pipeThrough(createTransformStream({ map: greet }))
for await (const message of greetings) console.log(message)
```

The return value is a pair of Web Streams with `readable` and `writable`. You can pipe through it, write to it or read from it. The pair observes both reader cancellation and writer abort, including in browsers where a transformer cancellation hook is unavailable. With a manual writer, start a read before awaiting the corresponding write.

## Receive a Blood callback as a stream

Build the [worker example](../examples/await.blood) with `node dist/cli.js build examples/await.blood -o .blood-js/worker`. The `@js await` directive lets Blood wait for the callback's Promise.

```blood
namespace async_example

/// @js await
pub fn visit(items: [i16], notify: i16 -> () fails E) fails E {
    for item in items { notify(item)? }
}
```

```js
import { createReadableStream } from "@farming-labs/blood-js/streams"
import { visit } from "./.blood-js/worker/index.js"

const items = Int16Array.of(40, 41, 42)
const values = createReadableStream({ produce: visit.bind(null, items) })
for await (const value of values) console.log(value)
```

A producer gets `(emit, signal)`. The first read starts the producer. Await every `emit(value)` before sending another item. The next read lets the producer continue, even after the final value. Read until `done` or use `for await` to finish the stream. Cancel the stream or pass an external `signal` to release a waiting producer. With [`fails E`](usage.md#let-a-callback-throw), Blood then also frees the values of the producer. Write `@js await queue` to let it [work ahead](usage.md#report-progress-without-waiting) of the reader by about 1 MB. A synchronous callback cannot pause generation for its consumer.

## Verify the adapter

The [stream tests](../test/streams.test.mjs) cover demand, cancellation, late replies and cleanup. The [binding tests](../test/streams-bindings.test.mjs) exercise compiled functions and strict TypeScript. Run `pnpm test:browser` to test [WebAssembly streaming in Chrome](../test/streams-browser.mjs).
