import { hash } from "node:crypto"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, isAbsolute, join, posix, relative } from "node:path"
import type { Environment, Plugin } from "vite"
import { build, BuildError, type BuildOptions, type BuildResult } from "./index.js"
import { renderEsm } from "./loaders.js"
import { findProject, isIgnored } from "./project.js"

export type BloodPluginOptions = Pick<BuildOptions, "async" | "release">

interface Addon {
  folder: string
  binary: string
  source: Buffer
  loader: string
}

interface DevAddon extends Pick<BuildResult, "outDir" | "cjs" | "binary"> {
  environment: Environment
  id: string
}

const cache = createRequire(import.meta.url).cache

/**
 * Compile .blood imports for Vite's Node server. Production builds default to release mode.
 * Each imported module must export every function selected by `async`.
 */
export function blood(options: BloodPluginOptions = {}): Plugin {
  const addons = new Map<string, Addon>()
  const temporary = new Set<DevAddon>()

  function dispose(addon: DevAddon) {
    rmSync(addon.outDir, { recursive: true, force: true })
    delete cache[addon.cjs]
    delete cache[addon.binary]
    temporary.delete(addon)
  }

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
      const outDir = mkdtempSync(join(realpathSync(tmpdir()), "blood-js-vite-"))
      let retained = false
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
        }
        const code = renderEsm(result.exports, loader)
        if (mode !== "build") {
          for (const old of temporary) {
            // A transformed module can still be waiting for its first evaluation.
            if (old.environment === this.environment && old.id === id && cache[old.cjs]?.loaded) {
              dispose(old)
            }
          }
          temporary.add({
            environment: this.environment,
            id,
            outDir,
            cjs: result.cjs,
            binary: result.binary,
          })
          retained = true
        }
        return { moduleType: "js", code }
      } finally {
        if (!retained) rmSync(outDir, { recursive: true, force: true })
      }
    },

    // Vite follows the files of a build. A new one can export more, or declare a missing type.
    hotUpdate({ type, file, modules }) {
      if (type !== "create" || !file.endsWith(".blood")) return
      const entries = [...this.environment.moduleGraph.idToModuleMap.values()].filter(({ id }) => {
        const project = id?.endsWith(".blood") && findProject(id)
        return project && !isIgnored(relative(project.root, file))
      })
      return [...modules, ...entries]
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
      for (const addon of temporary) {
        if (addon.environment === this.environment) dispose(addon)
      }
      if (this.environment.mode === "build") addons.clear()
    },
  }
}
