import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { digest } from "./artifacts.js"
import { BuildError, inspectBlood } from "./compiler.js"
import type { SourceFile } from "./signatures.js"

export interface Project {
  cwd: string
  // The copy of the entry that Blood compiles.
  entry: string
  copyOf: (file: string) => string
  adapter: string
  name: string
  // The package of the entry, and those whose functions or types it uses.
  dependencies: string[]
  caps: string[]
  sources: string[]
  sourceHash: string
}

function invalid(message: string): never {
  throw new BuildError("ERR_BLOOD_PROJECT", message)
}

function regular(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isFile())
    invalid(`Expected a regular file at ${file}. Replace links with local project files.`)
  return true
}

export function findProject(entry: string) {
  let owner: string | undefined
  for (let dir = dirname(entry); ; dir = dirname(dir)) {
    if (basename(dir) === "node_modules" || basename(dir).startsWith(".blood-js-")) break
    if (!owner && regular(join(dir, "package.blood"))) owner = dir
    if (regular(join(dir, "workspace.blood"))) {
      if (owner) return { owner, root: dir, workspace: true }
      break
    }
    if (dirname(dir) === dir || lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) break
  }
  if (owner) return { owner, root: owner, workspace: false }
}

// Hidden folders and node_modules never belong to a project, nor does a path that starts with `..`.
export function isIgnored(path: string) {
  return path.split(sep).some((part) => part.startsWith(".") || part === "node_modules")
}

// The sources of a package end where another package starts.
function* sourcesIn(dir: string, skipped: readonly string[] = []): Generator<string> {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name)
    if (isIgnored(item.name) || skipped.includes(path)) continue
    if (item.isDirectory()) {
      if (!regular(join(path, "package.blood")) && !regular(join(path, "workspace.blood")))
        yield* sourcesIn(path, skipped)
    } else if (item.name.endsWith(".blood")) yield path
  }
}

function confined(root: string, path: string) {
  const resolved = resolve(root, path)
  const rel = relative(root, resolved)
  if (
    isAbsolute(path) ||
    rel === ".." ||
    rel.startsWith(".." + sep) ||
    isAbsolute(rel) ||
    !lstatSync(resolved, { throwIfNoEntry: false })?.isDirectory() ||
    realpathSync(resolved) !== join(realpathSync(root), rel)
  )
    invalid(
      `Invalid package path ${path}. Keep packages inside the workspace and remove symbolic links.`,
    )
  return resolved
}

// The texts in a manifest by the field in front of them. Blood checks everything else.
function manifestTexts(file: string) {
  const fields = new Map<string, string[]>()
  const token = /\/\/.*|\b(\w+)\s*:|"((?:\\.|[^"\\])*)"/g
  let field: string[] = []
  for (const [, name, text] of readFileSync(file, "utf8").matchAll(token)) {
    if (name) fields.set(name, (field = []))
    else if (text !== undefined) field.push(text)
  }
  return fields
}

function sourceSettings(dir: string) {
  const manifest = manifestTexts(join(dir, "package.blood"))
  const [src] = manifest.get("src") ?? []
  const unloaded = (manifest.get("unloaded") ?? []).map((path) => {
    const pattern = path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*")
    return new RegExp(`^${pattern}(?:/|$)`)
  })
  return { root: src ? confined(dir, src) : dir, unloaded }
}

// Blood leaves the files with these names out of a build.
const testFile = /(?:^|\/)tests(?:\/|\.blood$)|_(?:tests?|spec)\.blood$/

function* folders(dir: string, deep: boolean): Generator<string> {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (!item.isDirectory() || item.name.startsWith(".")) continue
    const path = join(dir, item.name)
    yield path
    if (deep) yield* folders(path, deep)
  }
}

// `lib/*` lists the packages directly in a folder, and `lib/**` also those below them.
function memberFolders(root: string) {
  const found = new Set<string>()
  for (const path of manifestTexts(join(root, "workspace.blood")).get("members") ?? []) {
    const [, start = "", stars] = /^(.*?)\/?(\*\*?)?$/.exec(path)!
    const dir = confined(root, start)
    for (const folder of stars ? folders(dir, stars === "**") : [dir])
      if (regular(join(folder, "package.blood"))) found.add(folder)
  }
  return found
}

/**
 * The other sources of a project, which can declare the types of an entry. Those in the package of
 * the entry come first. This needs no compiler, unlike a build.
 */
export function otherSources(entry: string): SourceFile[][] {
  const project = findProject(entry)
  if (!project) return []
  function read(dir: string) {
    const { root, unloaded } = sourceSettings(dir)
    const files: SourceFile[] = []
    for (const filename of sourcesIn(root)) {
      const path = relative(project!.root, filename).split(sep).join("/")
      const manifest = /^(?:package|workspace)\.blood$/.test(basename(filename))
      if (filename === entry || manifest || unloaded.some((rule) => rule.test(path))) continue
      if (testFile.test(relative(root, filename).split(sep).join("/"))) continue
      if (regular(filename)) files.push({ filename, source: readFileSync(filename, "utf8") })
    }
    return files
  }
  const members = project.workspace ? memberFolders(project.root) : new Set<string>()
  members.delete(project.owner)
  // Exports keep this order, and every system lists a folder in its own.
  const byName = (a: SourceFile, b: SourceFile) => (a.filename < b.filename ? -1 : 1)
  return [read(project.owner), [...members].flatMap(read)].map((files) => files.sort(byName))
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

function members(root: string, work: string) {
  const metadata = inspectBlood(root, [
    "load",
    ".",
    "--stage-only",
    "--db",
    join(work, "metadata"),
  ]) as { packages?: unknown }
  if (!strings(metadata?.packages))
    invalid("Cannot list the Blood packages. Run blood check --offline in the project.")
  const packages = []
  for (const name of metadata.packages) {
    if (name === "std") continue
    const info = inspectBlood(root, ["pkg", "info", name]) as {
      source?: { kind?: unknown; path?: unknown }
      caps?: unknown
      src?: unknown
    }
    if (!info?.source?.kind)
      invalid(`Cannot read package ${name}. Check the manifest and lockfile.`)
    if (info.source.kind !== "workspace") continue
    const { path } = info.source
    const { caps, src } = info
    if (
      typeof path !== "string" ||
      !strings(caps) ||
      !caps.every((c) => /^[A-Za-z]+$/.test(c)) ||
      (src !== undefined && typeof src !== "string")
    )
      invalid(
        `Invalid metadata for package ${name}. Check the package source directory and capabilities.`,
      )
    const dir = confined(root, path)
    packages.push({ name, dir, caps, src: src ? confined(dir, src) : dir })
  }
  return packages
}

function standaloneWorkspace(manifest: string) {
  // Blood validates the manifest before staging. Move only the two fields
  // that become workspace-only when the adapter joins this package.
  let depth = 0
  let start = 0
  let member = manifest
  const moved: { start: number; end: number }[] = []
  for (const token of manifest.matchAll(/\/\/[^\n]*|"(?:\\.|[^"\\])*"|[{}[\]]|\b(\w+)\s*:/g)) {
    const key = token[1]
    if (depth === 1 && (key || token[0] === "}")) {
      if (start) moved.push({ start, end: token.index })
      start = key === "toolchain" || key === "grants" ? token.index : 0
    }
    if (token[0] === "{" || token[0] === "[") depth++
    if (token[0] === "}" || token[0] === "]") depth--
  }
  const root = moved.map(({ start, end }) => manifest.slice(start, end)).join("\n")
  for (const { start, end } of moved.reverse()) member = member.slice(0, start) + member.slice(end)
  return { member, workspace: 'Workspace { members: ["."]\n' + root + "\n}" }
}

function addAdapter(workspace: string, adapter: string) {
  // Preserve the compiler pin, grants and member globs exactly as written.
  let found = false
  const text = workspace.replace(/\/\/[^\n]*|"(?:\\.|[^"\\])*"|\bmembers\s*:\s*\[/g, (token) => {
    if (!token.startsWith("members")) return token
    found = true
    return token + JSON.stringify(adapter) + ", "
  })
  if (!found) invalid("Cannot add the binding package. Declare a members list in workspace.blood.")
  return text
}

export function stageProject(
  work: string,
  entry: string,
  // The sources that the declarations came from, as they were at that time.
  known: ReadonlyMap<string, string>,
  // The files that declare exports or their types.
  used: readonly string[],
  outDir: string,
): Project | undefined {
  const project = findProject(entry)
  if (!project) return
  const { root, owner } = project
  const packages = members(root, work)
  const pkg = packages.find((p) => p.dir === owner)
  if (!pkg) invalid(`Package ${owner} is missing from the workspace. Add it to workspace.blood.`)
  const files = new Map<string, Buffer>()
  function add(file: string) {
    if (!regular(file)) invalid(`Missing ${file}. Restore the project source and build again.`)
    const source = known.get(file)
    files.set(file, source === undefined ? readFileSync(file) : Buffer.from(source))
  }
  const dependencies = new Set([pkg.name])
  for (const member of packages) {
    add(join(member.dir, "package.blood"))
    for (const file of sourcesIn(member.src, [outDir, work])) {
      add(file)
      if (used.includes(file)) dependencies.add(member.name)
    }
  }
  if (!files.has(entry))
    invalid(`The entry ${entry} is outside its package sources. Use a file under ${pkg.src}.`)
  const lock = join(root, "package.lock")
  if (regular(lock)) add(lock)
  const manifest = join(root, "workspace.blood")
  if (project.workspace) add(manifest)
  const cwd = join(work, "project")
  const sources = [...files.keys()].sort()
  const inputs = sources.map((file) => {
    const content = files.get(file)!
    const path = relative(root, file)
    const dest = join(cwd, path)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, content)
    return [path.split(sep).join("/"), digest(content)]
  })
  let name = "blood_js_adapter"
  while (
    packages.some((p) => p.name === name) ||
    lstatSync(join(cwd, name), { throwIfNoEntry: false })
  )
    name += "_"
  const adapter = join(cwd, name)
  mkdirSync(adapter)
  let original = files.get(manifest)?.toString("utf8")
  if (original === undefined) {
    const { member, workspace } = standaloneWorkspace(
      files.get(join(owner, "package.blood"))!.toString("utf8"),
    )
    writeFileSync(join(cwd, "package.blood"), member)
    original = workspace
  }
  writeFileSync(join(cwd, "workspace.blood"), addAdapter(original, name))
  const sourceHash = digest(JSON.stringify([relative(root, entry).split(sep).join("/"), inputs]))
  const copyOf = (file: string) => join(cwd, relative(root, file))
  return {
    name,
    cwd,
    entry: copyOf(entry),
    copyOf,
    adapter,
    dependencies: [...dependencies],
    caps: pkg.caps,
    sources,
    sourceHash,
  }
}
