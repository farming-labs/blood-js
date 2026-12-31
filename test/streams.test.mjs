import assert from "node:assert/strict"
import { getEventListeners } from "node:events"
import { Readable } from "node:stream"
import test from "node:test"
import {
  createReadableStream,
  createTransformStream,
  mapStream,
} from "@farming-labs/blood-js/streams"

test("reading once starts one operation and cancelling releases the source", async () => {
  const log = []
  const reason = new Error("done")
  const source = new ReadableStream(
    {
      pull(controller) {
        log.push("next")
        controller.enqueue(21)
      },
      cancel(value) {
        log.push(value)
      },
    },
    { highWaterMark: 0 },
  )
  const stream = mapStream({
    source,
    map(x) {
      log.push(x)
      return x * 2
    },
  })
  const reader = stream.getReader()
  assert.deepEqual(log, [])
  assert.deepEqual(await reader.read(), { value: 42, done: false })
  assert.deepEqual(log, ["next", 21])
  await reader.cancel(reason)
  assert.deepEqual(log, ["next", 21, reason])
  assert.equal(source.locked, false)
})

test("tasks run in order, even when several readers request chunks", async () => {
  const seen = []
  const first = Promise.withResolvers()
  const release = Promise.withResolvers()
  const calls = mapStream({
    source: [1, 2, 3],
    task: async (value, signal) => {
      assert.ok(signal instanceof AbortSignal)
      seen.push(value)
      if (value === 1) {
        first.resolve()
        await release.promise
      }
      return value * 2
    },
  })
  const reader = calls.getReader()
  const pending = Array.from({ length: 4 }, () => reader.read())
  await first.promise
  assert.deepEqual(seen, [1])
  release.resolve()
  assert.deepEqual(
    (await Promise.all(pending)).map((r) => r.value),
    [2, 4, 6, undefined],
  )
  await reader.closed
})

test("cancellation aborts a pending operation and releases the iterator once", async () => {
  const started = Promise.withResolvers()
  const ctl = new AbortController()
  let returns = 0
  async function* items() {
    try {
      yield 1
      assert.fail("read ahead")
    } finally {
      returns++
    }
  }
  const reader = mapStream({
    source: items(),
    signal: ctl.signal,
    task(_, signal) {
      started.resolve(signal)
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      )
    },
  }).getReader()
  const pending = reader.read()
  const signal = await started.promise
  const reason = new Error("cancelled")
  ctl.abort(reason)
  await assert.rejects(pending, (e) => e === reason)
  assert.equal(signal.reason, reason)
  assert.equal(returns, 1)
  assert.equal(getEventListeners(ctl.signal, "abort").length, 0)
})

test("aborting during an idle source read unlocks Web Streams and destroys Node streams", async () => {
  for (const kind of ["node", "web"]) {
    const started = Promise.withResolvers()
    const ctl = new AbortController()
    const source =
      kind === "node"
        ? new Readable({
            read() {
              started.resolve()
            },
          })
        : new ReadableStream(
            {
              pull() {
                started.resolve()
              },
            },
            { highWaterMark: 0 },
          )
    const reader = mapStream({ source, map: () => assert.fail(), signal: ctl.signal }).getReader()
    const item = reader.read()
    await started.promise
    ctl.abort("ended")
    await assert.rejects(item, (e) => e === "ended")
    if (kind === "node") assert.equal(source.destroyed, true)
    else assert.equal(source.locked, false)
  }
})

test("iterator failures, user failures and cancellation cleanup remain observable", async () => {
  const failure = new Error("original")
  const cleanup = new Error("cleanup")
  const source = new ReadableStream({
    pull(c) {
      c.error(failure)
    },
  })
  await assert.rejects(Array.fromAsync(mapStream({ source, map: (n) => n })), (e) => e === failure)
  assert.equal(source.locked, false)
  let cancelled
  const bad = new ReadableStream({
    start(c) {
      c.enqueue(1)
    },
    cancel(reason) {
      cancelled = reason
    },
  })
  await assert.rejects(
    Array.fromAsync(
      mapStream({
        source: bad,
        map() {
          throw failure
        },
      }),
    ),
    (e) => e === failure,
  )
  assert.equal(cancelled, failure)
  assert.equal(bad.locked, false)
  const blocked = new ReadableStream({
    cancel() {
      throw cleanup
    },
  })
  await assert.rejects(mapStream({ source: blocked, map: (n) => n }).cancel(), (e) => e === cleanup)
  assert.equal(blocked.locked, false)
})

test("invalid options and an already aborted request do no work", async () => {
  const source = new ReadableStream()
  assert.throws(() => mapStream({ source }), { code: "ERR_INVALID_ARG_TYPE" })
  assert.throws(() => mapStream({ source, map: (n) => n, task: async (n) => n }), {
    code: "ERR_INVALID_ARG_TYPE",
  })
  assert.throws(() => mapStream({ source: {}, map: (n) => n }), { code: "ERR_INVALID_ARG_TYPE" })
  assert.throws(() => createReadableStream({ produce: 1 }), { code: "ERR_INVALID_ARG_TYPE" })
  const reason = new Error("already")
  const controller = new AbortController()
  controller.abort(reason)
  const aborted = mapStream({ source, map: () => assert.fail(), signal: controller.signal })
  await assert.rejects(aborted.getReader().read(), (e) => e === reason)
  assert.equal(source.locked, false)
  await createReadableStream({ produce: () => assert.fail() }).cancel()
})

test("pipeThrough propagates backpressure and processing failures", async () => {
  const input = Readable.toWeb(Readable.from([1, 2, 3]))
  assert.deepEqual(
    await Array.fromAsync(input.pipeThrough(createTransformStream({ map: (n) => n * 2 }))),
    [2, 4, 6],
  )
  const reason = new Error("bad chunk")
  const pair = createTransformStream({
    map() {
      throw reason
    },
  })
  const reader = pair.readable.getReader()
  const writer = pair.writable.getWriter()
  await Promise.all([
    assert.rejects(reader.read(), (e) => e === reason),
    assert.rejects(writer.write(1), (e) => e === reason),
  ])
})

test("cancelling either end of a transform aborts an in-flight task", async () => {
  for (const side of ["read", "write", "external"]) {
    const started = Promise.withResolvers()
    const ctl = new AbortController()
    const pair = createTransformStream({
      signal: ctl.signal,
      task(_value, signal) {
        started.resolve(signal)
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        )
      },
    })
    const writer = pair.writable.getWriter()
    const reader = pair.readable.getReader()
    const reason = new Error("bye")
    const pendingRead = reader.read()
    const pendingWrite = writer.write(1)
    const signal = await started.promise
    const rejected = assert.rejects(pendingWrite, (e) => e === reason)
    if (side === "read") {
      await reader.cancel(reason)
      assert.equal((await pendingRead).done, true)
    } else {
      const failed = assert.rejects(pendingRead, (e) => e === reason)
      if (side === "write") await writer.abort(reason)
      else ctl.abort(reason)
      await failed
    }
    await rejected
    assert.equal(signal.reason, reason)
    assert.equal(getEventListeners(ctl.signal, "abort").length, 0)
  }
})

test("a producer starts on demand and waits for the next read", async () => {
  const events = []
  const source = createReadableStream({
    produce: async (emit) => {
      for (const n of [1, 2, 3]) {
        events.push(n)
        await emit(n)
      }
    },
  })
  const reader = source.getReader()
  assert.deepEqual(events, [])
  assert.equal((await reader.read()).value, 1)
  assert.deepEqual(events, [1])
  const rest = await Promise.all([reader.read(), reader.read(), reader.read()])
  assert.deepEqual(
    rest.map((r) => r.value),
    [2, 3, undefined],
  )
  await reader.closed
})

test("a producer reports failure and observes reader cancellation at an awaited emission", async () => {
  const reason = new Error("end")
  const stopped = Promise.withResolvers()
  const reader = createReadableStream({
    produce: async (emit, signal) => {
      try {
        await emit("abc")
        assert.fail("continued")
      } catch (e) {
        stopped.resolve([e, signal.reason])
        throw e
      }
    },
  }).getReader()
  assert.equal((await reader.read()).value, "abc")
  await reader.cancel(reason)
  assert.deepEqual(await stopped.promise, [reason, reason])
  const failed = createReadableStream({
    produce: async (emit) => {
      await emit(0)
      throw reason
    },
  }).getReader()
  assert.equal((await failed.read()).value, 0)
  await assert.rejects(failed.read(), (e) => e === reason)
})

test("late and overlapping emissions fail without stranding the producer", async () => {
  let stale
  const stream = createReadableStream({
    produce: async (emit) => {
      stale = emit
    },
  })
  assert.equal((await stream.getReader().read()).done, true)
  assert.throws(() => stale(42), { code: "ERR_INVALID_ARG_TYPE" })
  const invalid = createReadableStream({
    produce: async (emit) => {
      emit(1)
      await emit(2)
    },
  }).getReader()
  assert.equal((await invalid.read()).value, 1)
  await assert.rejects(invalid.read(), /Await each/)
})

test("caller cancellation cannot be blocked by another abort listener", async () => {
  const ctl = new AbortController()
  ctl.signal.addEventListener("abort", (event) => event.stopImmediatePropagation())
  const signal = ctl.signal
  const source = new ReadableStream()
  const stream = mapStream({ source, map: (n) => n, signal })
  const reason = new Error("stop")
  ctl.abort(reason)
  await assert.rejects(stream.getReader().read(), (error) => error === reason)
  assert.equal(source.locked, false)
})

test("a transform can stop waiting for an uncooperative mapping Promise", async () => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const pair = createTransformStream({
    map() {
      started.resolve()
      return release.promise
    },
  })
  const writer = pair.writable.getWriter()
  const reader = pair.readable.getReader()
  const read = reader.read()
  const write = writer.write(1)
  await started.promise
  await reader.cancel("stop")
  assert.equal((await read).done, true)
  const rejected = assert.rejects(write, (error) => error === "stop")
  setImmediate(() => release.reject(new Error("late result")))
  await rejected
})
