import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"

test("one packed addon serves every supported host without build tools", (t) => {
  assert.ok(process.argv[2], "Pass the combined tasks tarball as a file path.")
  const cwd = mkdtempSync(join(tmpdir(), "blood-js-host-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, "package.json"), '{"private":true}')
  execFileSync(
    "npm",
    [
      "install",
      resolve(process.argv[2]),
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-update-notifier",
      "--cache",
      join(cwd, "cache"),
    ],
    { cwd },
  )
  execFileSync(process.execPath, ["--input-type=module"], {
    cwd,
    env: { HOME: cwd, PATH: "" },
    stdio: ["pipe", "inherit", "inherit"],
    input: `
      import assert from "node:assert/strict"
      import { readdirSync } from "node:fs"
      import { createRequire } from "node:module"
      import { addOne, applyTwice } from "tasks"

      const require = createRequire(import.meta.url)
      const { binaries } = require("./node_modules/tasks/package.json").bloodJs
      const targets = ["darwin-arm64", "linux-arm64-gnu", "linux-x64-gnu"]
      assert.deepEqual(Object.keys(binaries).sort(), targets)
      const files = readdirSync("node_modules/tasks").filter(name => name.endsWith(".node"))
      assert.deepEqual(files.sort(), targets.map(target => "tasks." + target + ".node"))

      const host = process.platform + "-" + process.arch + (process.platform === "linux" ? "-gnu" : "")
      const raw = require.resolve("./node_modules/tasks/" + binaries[host])
      assert.deepEqual(Object.keys(require.cache).filter(path => path.endsWith(".node")), [raw])
      for (const addon of [require("tasks"), require(raw)]) {
        assert.equal(addon.addOne, addOne)
        assert.equal(addon.applyTwice, applyTwice)
      }
      assert.equal(addOne(41), 42)
      const pending = applyTwice(40, addOne)
      assert.ok(pending instanceof Promise)
      assert.equal(await pending, 42)
      const failure = new Error("stop")
      await assert.rejects(applyTwice(0, () => { throw failure }), error => error === failure)
      const controller = new AbortController()
      const cancelled = applyTwice(0, addOne, controller.signal)
      controller.abort()
      await assert.rejects(cancelled, { code: "ERR_BLOOD_CANCELLED" })
      assert.equal(await applyTwice(38, value => value + 2), 42)
    `,
  })
})
