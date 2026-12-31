import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { join } from "node:path"
import { nodeHeaders } from "../dist/compiler.js"

// A separate addon keeps the CPU clock out of both implementations.
export function nativeThreadClock(dir) {
  const binary = join(dir, "thread-clock.node")
  const linking =
    process.platform === "darwin" ? ["-bundle", "-undefined", "dynamic_lookup"] : ["-shared"]
  execFileSync(process.env.CC ?? "cc", [
    "-std=c11",
    "-DNAPI_VERSION=8",
    "-fPIC",
    "-O2",
    "-I",
    nodeHeaders(),
    join(import.meta.dirname, "clock.c"),
    ...linking,
    "-o",
    binary,
  ])
  return createRequire(import.meta.url)(binary)
}

export function nodeThreadClock() {
  const { user, system } = process.threadCpuUsage()
  return (user + system) * 1000
}
