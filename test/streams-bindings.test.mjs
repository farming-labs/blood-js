import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { test, before, after } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm } from "@farming-labs/blood-js"
import {
  createTransformStream,
  createReadableStream,
  mapStream,
} from "@farming-labs/blood-js/streams"

const dir = mkdtempSync(join(tmpdir(), "blood-js-streams-"))
const require = createRequire(import.meta.url)
const example = (name) => fileURLToPath(new URL("../examples/" + name + ".blood", import.meta.url))
let native, web, visit
before(async () => {
  const entry = example("math")
  native = require(
    build({ entry, outDir: join(dir, "native"), async: ["sum"], release: true }).binary,
  )
  const wasm = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  visit = require(
    build({ entry: example("await"), outDir: join(dir, "producer"), release: true }).binary,
  ).visit
})
after(() => rmSync(dir, { recursive: true, force: true }))

test("native and WebAssembly functions transform Node readables and Web Streams", async () => {
  const chunks = [
    Buffer.from([255, 40, 2, 255]).subarray(1, 3),
    new Uint8Array(),
    Uint8Array.of(1, 2, 3),
  ]
  const expected = [42n, 0n, 6n]
  assert.deepEqual(
    await Array.fromAsync(mapStream({ source: Readable.from(chunks), task: native.sum })),
    expected,
  )
  assert.deepEqual(await Array.fromAsync(mapStream({ source: chunks, map: web.sum })), expected)
  const names = Readable.toWeb(Readable.from(["JS", "ሰላም"]))
  assert.deepEqual(
    await Array.fromAsync(names.pipeThrough(createTransformStream({ map: native.greet }))),
    ["Hello, JS!", "Hello, ሰላም!"],
  )
  await assert.rejects(Array.fromAsync(mapStream({ source: [1], task: native.sum })), {
    code: "ERR_INVALID_ARG_TYPE",
  })
  assert.equal(await native.sum(chunks[0]), 42n)
})

test("an awaited worker callback produces one item per read and cancellation stops further calls", async () => {
  const trace = []
  const finished = Promise.withResolvers()
  const items = Int16Array.of(1, -2, 3)
  const reader = createReadableStream({
    produce(emit, signal) {
      const work = visit(
        items,
        (n) => {
          trace.push(n)
          return emit(n)
        },
        signal,
      )
      finished.resolve(work)
      return work
    },
  }).getReader()
  assert.equal((await reader.read()).value, 1)
  assert.deepEqual(trace, [1])
  const rejection = assert.rejects(finished.promise, { code: "ERR_BLOOD_CANCELLED" })
  await reader.cancel()
  await rejection
  assert.deepEqual(trace, [1])
  const stream = createReadableStream({ produce: visit.bind(null, items) })
  assert.deepEqual(await Array.fromAsync(stream), [1, -2, 3])
  assert.deepEqual(
    await Array.fromAsync(createReadableStream({ produce: visit.bind(null, new Int16Array()) })),
    [],
  )
})

test("stream element types flow from generated native and browser declarations", () => {
  mkdirSync(join(dir, "node_modules/@farming-labs"), { recursive: true })
  symlinkSync(
    fileURLToPath(new URL("../", import.meta.url)),
    join(dir, "node_modules/@farming-labs/blood-js"),
    "dir",
  )
  writeFileSync(
    join(dir, "types.mts"),
    `
import { createReadableStream, createTransformStream, mapStream } from "@farming-labs/blood-js/streams"
import { sum, greet } from "./native/index.js"
import { visit } from "./producer/index.js"
import { instantiate } from "./web/index.js"
const source = new ReadableStream<Uint8Array>()
const a: ReadableStream<bigint> = mapStream({source,task:sum})
const web=await instantiate(new Uint8Array())
const b: ReadableStream<bigint> = source.pipeThrough(createTransformStream({map:web.sum}))
const c: ReadableStream<string> = mapStream({source:["A"],map:greet})
const d: ReadableStream<number> = createReadableStream({produce:visit.bind(null,new Int16Array())})
// @ts-expect-error A worker expects byte chunks.
mapStream({source:["bad"],task:sum})
// @ts-expect-error Pick a single mapping operation.
mapStream({source,map:web.sum,task:sum})
// @ts-expect-error Sync exports take exactly one argument.
mapStream({source,task:web.sum})
// @ts-expect-error An emitted i16 is a number.
const wrong: ReadableStream<string> = createReadableStream({produce:visit.bind(null,new Int16Array())})
`,
  )
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      "--strict",
      "--noEmit",
      "--module",
      "nodenext",
      "--target",
      "es2022",
      "types.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})
