import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { buildWasm } from "blood-js"

test("Chrome imports a standalone build and fetches its WebAssembly bytes", async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "blood-js-browser-"))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const { binary } = buildWasm({
    entry: fileURLToPath(new URL("../examples/math.blood", import.meta.url)),
    outDir,
    release: true,
  })
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const files = new Set(["index.js", "runtime.js", basename(binary)])
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname.slice(1)
    if (path === "") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
    if (!files.has(path)) return route.abort()
    return route.fulfill({
      path: join(outDir, path),
      contentType: path.endsWith(".wasm") ? "application/wasm" : "text/javascript",
    })
  })
  await page.goto("https://example.test/")
  const result = await page.evaluate(async () => {
    const { instantiate, url } = await import("./index.js")
    const math = await instantiate(await (await fetch(url)).arrayBuffer())
    return [math.add(20, 22), math.greet("世界"), math.sum(Uint8Array.of(1, 2, 3))]
  })
  assert.deepEqual(result, [42, "Hello, 世界!", 6n])
})
