export const targets = [
  "android-arm64",
  "darwin-arm64",
  "darwin-x64",
  "win32-x64",
  "win32-arm64",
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
function elfTarget(data: Buffer, machine: number): NativeTarget | undefined {
  if (data.length < 64 || data.readUInt16LE(54) !== 56) return
  const offset = (at: number) => Number(data.readBigUInt64LE(at))
  const start = offset(32),
    count = data.readUInt16LE(56)
  if (start < 64 || start + 56 * count > data.length) return
  const segments = []
  let dynamic
  let android = false
  for (let i = 0; i < count; i++) {
    const p = start + 56 * i
    const type = data.readUInt32LE(p)
    if (type !== 1 && type !== 2 && type !== 4) continue
    const segment = { offset: offset(p + 8), address: offset(p + 16), size: offset(p + 32) }
    if (segment.offset + segment.size > data.length) return
    if (type === 1) segments.push(segment)
    else if (type === 2) dynamic = segment
    else {
      // Bionic and musl both use libc.so. The NDK records Android's API level in PT_NOTE.
      const end = segment.offset + segment.size
      for (let note = segment.offset; note < end;) {
        if (note + 12 > end) return
        const namesz = data.readUInt32LE(note)
        const descsz = data.readUInt32LE(note + 4)
        const type = data.readUInt32LE(note + 8)
        const name = note + 12
        const desc = name + Math.ceil(namesz / 4) * 4
        note = desc + Math.ceil(descsz / 4) * 4
        if (note > end) return
        if (namesz === 8 && data.toString("latin1", name, name + 8) === "Android\0") {
          if (android || type !== 1 || descsz < 4 || data.readUInt32LE(desc) !== 28) return
          android = true
        }
      }
    }
  }
  if (!dynamic) return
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
  if (!load || !address || !size) return
  const base = load.offset + (address - load.address)
  const strings = data.subarray(base, base + size)
  const libs = []
  for (const index of names) {
    if (index >= size) return
    const end = strings.indexOf(0, index)
    if (end < 0) return
    libs.push(strings.toString("utf8", index, end))
  }
  const glibc = libs.includes("libc.so.6")
  const musl = libs.includes(machine === 62 ? "libc.musl-x86_64.so.1" : "libc.musl-aarch64.so.1")
  const libc = libs.includes("libc.so")
  if (android) {
    if (machine === 183 && libc && !glibc && !musl) return "android-arm64"
    return
  }
  // An Android binary with a missing ABI note must not select the musl loader.
  if (libc && (libs.includes("libdl.so") || libs.includes("libm.so"))) return
  if (glibc === (musl || libc)) return
  return `linux-${machine === 62 ? "x64" : "arm64"}-${glibc ? "gnu" : "musl"}`
}

// Inspect the on-disk PE tables without loading a binary built for another host.
function windowsTarget(data: Buffer): NativeTarget | undefined {
  if (data.length < 64) return
  const pe = data.readUInt32LE(60)
  const opt = pe + 24
  if (pe < 64 || opt + 128 > data.length || data.readUInt32LE(pe) !== 0x4550) return
  const cpu = data.readUInt16LE(pe + 4)
  if (cpu !== 0x8664 && cpu !== 0xaa64) return
  if ((data.readUInt16LE(pe + 22) & 0x2002) !== 0x2002 || data.readUInt16LE(opt) !== 0x20b) return
  const table = opt + data.readUInt16LE(pe + 20)
  const count = data.readUInt16LE(pe + 6)
  const directories = data.readUInt32LE(opt + 108)
  const headerEnd = table + count * 40
  if (
    directories < 2 ||
    opt + 112 + directories * 8 > table ||
    !count ||
    count > 96 ||
    headerEnd > data.length
  )
    return
  const sections: { address: number; size: number; offset: number; executable: boolean }[] = []
  for (let i = 0; i < count; i++) {
    const p = table + i * 40
    const address = data.readUInt32LE(p + 12)
    const raw = data.readUInt32LE(p + 16)
    const offset = data.readUInt32LE(p + 20)
    if (!raw) continue
    if (offset < headerEnd || offset + raw > data.length) return
    const size = Math.min(raw, data.readUInt32LE(p + 8) || raw)
    const executable = (data.readUInt32LE(p + 36) & 0x20000000) !== 0
    sections.push({ address, size, offset, executable })
  }
  function locate(address: number, bytes: number, code = false) {
    if (!address || !bytes) return
    for (const section of sections) {
      if (code && !section.executable) continue
      const rel = address - section.address
      if (rel >= 0 && rel + bytes <= section.size) return section.offset + rel
    }
  }
  function matches(address: number, name: string) {
    const p = locate(address, name.length + 1)
    return (
      p !== undefined &&
      data[p + name.length] === 0 &&
      data.toString("latin1", p, p + name.length) === name
    )
  }
  const exportRva = data.readUInt32LE(opt + 112)
  const exportSize = data.readUInt32LE(opt + 116)
  const importSize = data.readUInt32LE(opt + 124)
  const exports = locate(exportRva, exportSize)
  const imports = locate(data.readUInt32LE(opt + 120), importSize)
  if (exports === undefined || imports === undefined || exportSize < 40 || importSize < 40) return
  let node = false
  for (let p = imports; p + 20 <= imports + importSize; p += 20) {
    const name = data.readUInt32LE(p + 12)
    if (!name) break
    if (matches(name, "node.exe")) {
      const firstThunk = locate(data.readUInt32LE(p + 16), 8)
      node = firstThunk !== undefined && data.readBigUInt64LE(firstThunk) !== 0n
      break
    }
  }
  if (!node) return
  const functions = data.readUInt32LE(exports + 20)
  const length = data.readUInt32LE(exports + 24)
  const entries = locate(data.readUInt32LE(exports + 28), functions * 4)
  const names = locate(data.readUInt32LE(exports + 32), length * 4)
  const ordinals = locate(data.readUInt32LE(exports + 36), length * 2)
  if (entries === undefined || names === undefined || ordinals === undefined || length > functions)
    return
  const required = new Set(["napi_register_module_v1", "node_api_module_get_api_version_v1"])
  for (let i = 0; i < length && required.size; i++) {
    const address = data.readUInt32LE(names + i * 4)
    for (const name of required) {
      if (!matches(address, name)) continue
      const ordinal = data.readUInt16LE(ordinals + i * 2)
      if (ordinal >= functions) return
      const fn = data.readUInt32LE(entries + ordinal * 4)
      // An address inside the export directory forwards to a different DLL.
      if ((fn >= exportRva && fn < exportRva + exportSize) || locate(fn, 1, true) === undefined)
        return
      required.delete(name)
    }
  }
  if (!required.size) return cpu === 0x8664 ? "win32-x64" : "win32-arm64"
}

export function targetOf(bytes: Uint8Array): NativeTarget | undefined {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (data.length < 32) return
  if (data.readUInt16LE(0) === 0x5a4d) return windowsTarget(data)
  if (data.readUInt32LE(0) === 0xfeedfacf && data.readUInt32LE(12) === 8) {
    const cpu = data.readUInt32LE(4)
    if (cpu === 0x0100000c) return "darwin-arm64"
    if (cpu === 0x01000007) return "darwin-x64"
    return
  }
  if (
    data.readUInt32BE(0) !== 0x7f454c46 ||
    data[4] !== 2 ||
    data[5] !== 1 ||
    data.readUInt16LE(16) !== 3
  )
    return
  const machine = data.readUInt16LE(18)
  if (machine !== 62 && machine !== 183) return
  return elfTarget(data, machine)
}
