type Source<T> = ReadableStream<T> | AsyncIterable<T> | Iterable<T>

export type TransformOptions<I, O> = { signal?: AbortSignal } & (
  | { map: (value: I) => O | PromiseLike<O>; task?: never }
  | { task: (value: I, signal: AbortSignal) => PromiseLike<O>; map?: never }
)

export interface ProducerOptions<T> {
  /** Await each emission before starting the next one. */
  produce: (emit: (value: T) => Promise<void>, signal: AbortSignal) => PromiseLike<void>
  signal?: AbortSignal
}

function invalid(message: string): never {
  throw Object.assign(new TypeError(message), { code: "ERR_INVALID_ARG_TYPE" })
}

function operation<I, O>({ map, task }: TransformOptions<I, O>) {
  if (!(
    (typeof map === "function" && task === undefined) ||
    (typeof task === "function" && map === undefined)
  ))
    invalid("Pass one function as `map` or `task`.")
  return (value: I, signal: AbortSignal) => {
    let abort: () => void
    // A user callback can ignore the signal. A late rejection must still have a handler.
    return new Promise<O>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener("abort", abort, { once: true })
      Promise.resolve(task ? task(value, signal) : map!(value)).then(resolve, reject)
    }).finally(() => signal.removeEventListener("abort", abort))
  }
}

function output<T>(
  external: AbortSignal | undefined,
  pull: () => void | Promise<void>,
  cancel: (reason: unknown) => void | Promise<void>,
) {
  const abort = new AbortController()
  let controller: ReadableStreamDefaultController<T>
  let done = false
  // An unrelated listener on the caller's signal can stop event propagation.
  const upstream = external === undefined ? undefined : AbortSignal.any([external])
  const onAbort = () => fail(upstream!.reason)
  function finish() {
    done = true
    upstream?.removeEventListener("abort", onAbort)
  }
  function stop(reason: unknown) {
    if (done) return
    finish()
    abort.abort(reason)
    return cancel(reason)
  }
  async function fail(reason: unknown) {
    if (done) return
    try {
      await stop(reason)
    } catch (cleanup) {
      if (!Object.is(cleanup, reason))
        reason = new AggregateError(
          [reason, cleanup],
          "Stream processing and cleanup both failed.",
          { cause: reason },
        )
    }
    controller.error(reason)
  }
  const readable = new ReadableStream<T>(
    {
      start(target) {
        controller = target
        if (upstream?.aborted) return onAbort()
        upstream?.addEventListener("abort", onAbort, { once: true })
      },
      async pull() {
        if (done) return
        try {
          await pull()
        } catch (e) {
          await fail(e)
        }
      },
      cancel: stop,
    },
    { highWaterMark: 0 },
  )
  return {
    readable,
    signal: abort.signal,
    get closed() {
      return done
    },
    fail,
    enqueue(value: T) {
      if (!done) controller.enqueue(value)
    },
    close() {
      if (!done) {
        finish()
        controller.close()
      }
    },
  }
}

function open<I>(source: Source<I>) {
  if (
    source &&
    typeof source === "object" &&
    "getReader" in source &&
    typeof source.getReader === "function"
  ) {
    const reader = source.getReader()
    return {
      next: () => reader.read(),
      release: () => reader.releaseLock(),
      async cancel(reason: unknown) {
        try {
          await reader.cancel(reason)
        } finally {
          reader.releaseLock()
        }
      },
    }
  }
  const iterator =
    (source as AsyncIterable<I>)?.[Symbol.asyncIterator]?.() ??
    (source as Iterable<I>)?.[Symbol.iterator]?.()
  if (!iterator || typeof iterator.next !== "function")
    invalid("Pass a readable stream or iterable as `source`.")
  return {
    next: () => iterator.next(),
    release: () => {},
    async cancel() {
      // A Node readable's iterator may already be waiting for I/O in next().
      if (
        typeof source === "object" &&
        "readable" in source &&
        source.readable &&
        "destroy" in source &&
        typeof source.destroy === "function"
      )
        source.destroy()
      await iterator.return?.()
    },
  }
}

/** Read one input chunk per request, with at most one Blood call in flight. */
export function mapStream<I, O>(
  options: TransformOptions<I, O> & { source: Source<I> },
): ReadableStream<O> {
  const run = operation(options)
  let input: ReturnType<typeof open<I>>
  const stream = output<O>(
    options.signal,
    async () => {
      const item = await input.next()
      if (stream.signal.aborted) return
      if (item.done) {
        input.release()
        stream.close()
      } else stream.enqueue(await run(item.value, stream.signal))
    },
    (reason) => input?.cancel(reason),
  )
  if (!stream.signal.aborted) {
    try {
      input = open(options.source)
    } catch (e) {
      void stream.fail(e)
      throw e
    }
  }
  return stream.readable
}

/** A Web Streams pair for pipeThrough, with cancellation from either side. */
export function createTransformStream<I, O>(
  options: TransformOptions<I, O>,
): { readable: ReadableStream<O>; writable: WritableStream<I> } {
  const run = operation(options)
  let writer: WritableStreamDefaultController
  let ready = false
  let resume: (() => void) | undefined
  const writable = new WritableStream<I>({
    start(controller) {
      writer = controller
    },
    async write(value) {
      if (!ready)
        await new Promise<void>((resolve) => {
          resume = resolve
        })
      ready = false
      stream.signal.throwIfAborted()
      try {
        const result = await run(value, stream.signal)
        stream.signal.throwIfAborted()
        stream.enqueue(result)
      } catch (e) {
        await stream.fail(e)
        throw e
      }
    },
    close() {
      writer.signal.removeEventListener("abort", abort)
      stream.close()
    },
  })
  const stream = output<O>(
    options.signal,
    () => {
      ready = true
      resume?.()
      resume = undefined
    },
    (reason) => {
      writer.signal.removeEventListener("abort", abort)
      if (!writer.signal.aborted) writer.error(reason)
      resume?.()
      resume = undefined
    },
  )
  function abort() {
    void stream.fail(writer.signal.reason)
  }
  if (!stream.signal.aborted) writer!.signal.addEventListener("abort", abort, { once: true })
  return { readable: stream.readable, writable }
}

/** Turn an awaited callback producer into a demand-driven Web Stream. */
export function createReadableStream<T>({
  produce,
  signal,
}: ProducerOptions<T>): ReadableStream<T> {
  if (typeof produce !== "function") invalid("Pass a function as `produce`.")
  let pending: { resolve: () => void; reject: (reason: unknown) => void } | undefined
  let started = false
  function emit(value: T) {
    stream.signal.throwIfAborted()
    if (stream.closed) invalid("Only call `emit` while the producer is active.")
    if (pending) invalid("Await each `emit(value)` before sending the next item.")
    return new Promise<void>((resolve, reject) => {
      pending = { resolve, reject }
      stream.enqueue(value)
    })
  }
  const stream = output<T>(
    signal,
    () => {
      if (started) {
        pending?.resolve()
        pending = undefined
      } else {
        started = true
        void run()
      }
    },
    (reason) => {
      pending?.reject(reason)
      pending = undefined
    },
  )
  async function run() {
    try {
      await produce(emit, stream.signal)
      if (pending) invalid("Await each `emit(value)` before returning from `produce`.")
      stream.close()
    } catch (error) {
      pending?.resolve()
      pending = undefined
      await stream.fail(error)
    }
  }
  return stream.readable
}
