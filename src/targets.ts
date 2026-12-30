export const targets = [
  "darwin-arm64",
  "linux-x64-gnu",
  "linux-arm64-gnu",
  "linux-x64-musl",
  "linux-arm64-musl",
] as const
export type NativeTarget = (typeof targets)[number]

export function isNativeTarget(value: unknown): value is NativeTarget {
  return targets.some((target) => target === value)
}

export function linuxLibc(report?: {
  header?: { glibcVersionRuntime?: string }
  sharedObjects?: string[]
}) {
  if (report?.header?.glibcVersionRuntime) return "gnu"
  if (
    report?.sharedObjects?.some((file) =>
      /(?:^|\/)(?:ld-musl-[\w-]+\.so\.1|libc\.musl-[\w-]+\.so\.1)$/.test(file),
    )
  )
    return "musl"
  return "unknown"
}

// The loader uses program headers even when debugging and section information is stripped.
function dependencies(data: Buffer) {
  if (data.length < 64 || data.readUInt16LE(54) !== 56) return []
  const offset = (at: number) => Number(data.readBigUInt64LE(at))
  const start = offset(32),
    count = data.readUInt16LE(56)
  if (start < 64 || start + 56 * count > data.length) return []
  const segments = []
  let dynamic
  for (let i = 0; i < count; i++) {
    const p = start + 56 * i
    const type = data.readUInt32LE(p)
    if (type !== 1 && type !== 2) continue
    const segment = { offset: offset(p + 8), address: offset(p + 16), size: offset(p + 32) }
    if (segment.offset + segment.size > data.length) return []
    if (type === 1) segments.push(segment)
    else dynamic = segment
  }
  if (!dynamic) return []
  const names = []
  let address = 0,
    size = 0
  for (let p = dynamic.offset; p + 16 <= dynamic.offset + dynamic.size; p += 16) {
    const tag = offset(p),
      value = offset(p + 8)
    if (tag === 0) break
    if (tag === 1) names.push(value)
    if (tag === 5) address = value
    if (tag === 10) size = value
  }
  const load = segments.find((s) => address >= s.address && address + size <= s.address + s.size)
  if (!load || !address || !size) return []
  const base = load.offset + (address - load.address)
  const strings = data.subarray(base, base + size)
  const result = []
  for (const index of names) {
    if (index >= size) return []
    const end = strings.indexOf(0, index)
    if (end < 0) return []
    result.push(strings.toString("utf8", index, end))
  }
  return result
}

export function targetOf(bytes: Uint8Array): NativeTarget | undefined {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (data.length < 32) return
  if (
    data.readUInt32LE(0) === 0xfeedfacf &&
    data.readUInt32LE(4) === 0x0100000c &&
    data.readUInt32LE(12) === 8
  )
    return "darwin-arm64"
  if (
    data.readUInt32BE(0) !== 0x7f454c46 ||
    data[4] !== 2 ||
    data[5] !== 1 ||
    data.readUInt16LE(16) !== 3
  )
    return
  const machine = data.readUInt16LE(18)
  if (machine !== 62 && machine !== 183) return
  const libs = dependencies(data)
  const glibc = libs.includes("libc.so.6")
  const musl =
    libs.includes("libc.so") ||
    libs.includes(machine === 62 ? "libc.musl-x86_64.so.1" : "libc.musl-aarch64.so.1")
  if (glibc === musl) return
  return `linux-${machine === 62 ? "x64" : "arm64"}-${glibc ? "gnu" : "musl"}`
}
