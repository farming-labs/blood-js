import { mkdtempSync, rmSync } from "node:fs"
import { createRequire, registerHooks } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { build } from "./index.js"

const require = createRequire(import.meta.url)
const modules = new Map<string, { id: string; source: string }>()

function compile(entry: string) {
  const cached = modules.get(entry)
  if (cached && require.cache[cached.id]) return cached.source

  const dir = mkdtempSync(join(tmpdir(), "blood-js-"))
  try {
    const { cjs, exports: names } = build({ entry, outDir: join(dir, "dist") })
    // Node keeps the mapped addon alive after its files are unlinked.
    const id = require.resolve(cjs)
    require(id)
    // Some Node versions pass import conditions for a CommonJS entry. Literal
    // assignments let Node discover named ESM exports through the same facade.
    const source = [
      `const $addon = require("node:module").createRequire(__filename).cache[${JSON.stringify(id)}].exports`,
      ...names.map((name) => `exports.${name} = $addon.${name}`),
    ].join("\n")
    modules.set(entry, { id, source })
    return source
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !url.endsWith(".blood") || /[?#]/.test(url)) {
      return nextLoad(url, context)
    }
    if (Object.keys(context.importAttributes ?? {}).length) {
      throw new TypeError("Remove import attributes from the Blood import.")
    }
    return {
      shortCircuit: true,
      format: "commonjs",
      source: compile(fileURLToPath(url)),
    }
  },
})

/** Stop handling new imports. Existing native bindings remain callable. */
export function unregister() {
  hooks.deregister()
  modules.clear()
}
