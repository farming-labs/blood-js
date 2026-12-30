import { hash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, isAbsolute, join, posix } from "node:path"
import type { Plugin } from "vite"
import { build, BuildError, type BuildOptions } from "./index.js"
import { renderEsm } from "./loaders.js"

export type BloodPluginOptions = Pick<BuildOptions, "async" | "release">

interface Addon {
  folder: string
  binary: string
  source: Buffer
  loader: string
}

/**
 * Compile .blood imports for Vite's Node server. Production builds default to release mode.
 * Each imported module must export every function selected by `async`.
 */
export function blood(options: BloodPluginOptions = {}): Plugin {
  const addons = new Map<string, Addon>()
  const temporary = new Set<string>()

  return {
    name: "blood-js",
    enforce: "pre",
    load(id) {
      if (!id.endsWith(".blood") || !isAbsolute(id) || id.includes("?")) return
      const { config, mode } = this.environment
      if (config.consumer !== "server" || config.ssr.target === "webworker") {
        throw new BuildError(
          "ERR_BLOOD_VITE_TARGET",
          "Native .blood imports require Node SSR. Move this import to a server module.",
        )
      }

      this.addWatchFile(id)
      // A new path on each reload keeps Node from returning the previous native module.
      const outDir = mkdtempSync(join(tmpdir(), "blood-js-vite-"))
      try {
        const result = build({
          ...options,
          entry: id,
          outDir,
          release: options.release ?? mode === "build",
        })
        for (const file of result.sources) if (file !== id) this.addWatchFile(file)
        let loader = result.cjs
        if (mode === "build") {
          const source = readFileSync(result.binary)
          const folder = "blood-" + hash("sha256", source).slice(0, 16)
          addons.set(id, {
            folder,
            binary: basename(result.binary),
            source,
            loader: readFileSync(loader, "utf8"),
          })
          loader = "./" + folder + "/index.cjs"
        } else {
          temporary.add(outDir)
        }
        return { moduleType: "js", code: renderEsm(result.exports, loader) }
      } finally {
        if (!temporary.has(outDir)) rmSync(outDir, { recursive: true, force: true })
      }
    },

    // Vite strips ordinary assets from SSR builds. Emit only the native files next to each owning chunk.
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const emitted = new Set<string>()
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== "chunk") continue
          for (const id of chunk.moduleIds) {
            const addon = addons.get(id)
            if (!addon) continue
            const dir = posix.join(posix.dirname(chunk.fileName), addon.folder)
            if (emitted.has(dir)) continue
            emitted.add(dir)
            this.emitFile({ type: "asset", fileName: dir + "/index.cjs", source: addon.loader })
            this.emitFile({
              type: "asset",
              fileName: dir + "/" + addon.binary,
              source: addon.source,
            })
          }
        }
      },
    },

    closeBundle() {
      for (const dir of temporary) rmSync(dir, { recursive: true, force: true })
      temporary.clear()
      addons.clear()
    },
  }
}
