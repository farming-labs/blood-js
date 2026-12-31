import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { buildWasm } from "@farming-labs/blood-js"

test("Chrome streams compiled Blood output and cancels a pending transform", async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "blood-js-streams-browser-"))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const entry = fileURLToPath(new URL("../examples/math.blood", import.meta.url))
  const web = buildWasm({ entry, outDir, release: true })
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const files = new Map([
    ["/streams.js", fileURLToPath(import.meta.resolve("@farming-labs/blood-js/streams"))],
    ["/index.js", web.esm],
    ["/runtime.js", join(outDir, "runtime.js")],
    ["/math.wasm", web.binary],
  ])
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
    if (!files.has(path)) return route.abort()
    return route.fulfill({
      path: files.get(path),
      contentType: path.endsWith(".wasm") ? "application/wasm" : "text/javascript",
    })
  })
  await page.goto("https://example.test/")
  const result = await page.evaluate(async () => {
    const { mapStream, createTransformStream } = await import("./streams.js")
    const { instantiate, url } = await import("./index.js")
    const math = await instantiate(await (await fetch(url)).arrayBuffer())
    const totals = mapStream({ source: [Uint8Array.of(40, 2), Uint8Array.of(2, 3)], map: math.sum })
    const messages = totals.pipeThrough(
      createTransformStream({ map: (n) => math.greet(String(n)) }),
    )
    const values = await Array.fromAsync(messages)
    const ready = Promise.withResolvers()
    const pair = createTransformStream({
      task(_input, signal) {
        ready.resolve(signal)
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        )
      },
    })
    const writer = pair.writable.getWriter()
    const reader = pair.readable.getReader()
    const read = reader.read()
    const write = writer.write(1).catch((e) => e)
    const signal = await ready.promise
    await reader.cancel("stop")
    return { values, done: (await read).done, reason: signal.reason, write: await write }
  })
  assert.deepEqual(result, {
    values: ["Hello, 42!", "Hello, 5!"],
    done: true,
    reason: "stop",
    write: "stop",
  })
})
