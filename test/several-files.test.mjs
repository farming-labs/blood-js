import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"

const root = realpathSync(mkdtempSync(join(tmpdir(), "blood-js-several-files-")))
after(() => rmSync(root, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url))
function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

// Every namespace has its own private LIMIT and check.
const shared = {
  "workspace.blood": 'Workspace { members: ["app", "lib/*"] }',
  "app/package.blood": `Package {
    name: "gallery", caps: [.Fs], src: "src", deps: [Dep { name: "color" }]
}`,
  "app/src/api.blood": `/// The pictures of a museum.
/// @js camelCase
/// @js export
/// @js export gallery.filters gallery.files
/// @js export color
namespace gallery.api

priv const LIMIT: u32 = 1
pub fn hang_all(widths: [u32]) -> Vec<Picture> {
    let out = Vec.new<Picture>()
    for width in widths { out.push(Picture.new(width)) }
    out
}
pub fn limit(n: u32 = LIMIT) -> u32 { n }
/// Uses a class of another namespace.
pub fn advance(mut counter: gallery.filters.Counter, by: u32) -> Option<u32> {
    counter.add(by)
    counter.step()
}
`,
  // The namespace of the entry.
  "app/src/picture.blood": `namespace gallery.api

priv const SMALL: u32 = 2
priv fn check(width: u32) -> bool { width < 100 }

/// A picture on the wall.
/// @js class
pub struct Picture { width: u32, priv title: str }
/// Hang a picture.
pub fn Picture.new(width: u32 = SMALL, title: str = "none") -> Picture requires check(width) {
    Picture { width, title: title.clone() }
}
priv fn Picture.secret(picture: Picture) -> u32 { picture.width * 2 }
pub fn Picture.double_width(picture: Picture) -> u32 { picture.secret() }
/// @js get name=title
pub fn Picture.read_title(picture: Picture) -> str { picture.title.clone() }
/// @js set name=title
pub fn Picture.write_title(mut picture: Picture, title: str) { picture.title = title.clone() }
/// @js const
pub const LARGEST_WIDTH: u32 = 99
pub const NOT_MARKED: u32 = 98
`,
  "app/src/filters/blur.blood": `namespace gallery.filters

priv const LIMIT: f64 = 1.5
priv fn check(radius: f64) -> bool { radius < 10.0 }

/// How to treat a picture.
pub struct Options { pub blur_radius: f64 = LIMIT, pub edge: Edge = .Clamp }
/// @js enum
pub enum Edge { Clamp, Wrap }
/// @js enum number
pub enum Unused { Zero, One }

/// Blur a picture.
pub fn blur_all(picture: gallery.api.Picture, options: Options = Options {}) -> f64 requires check(options.blur_radius) {
    options.blur_radius * picture.double_width().to_f64()
}
/// @js name=sharpenPicture
pub fn sharpen(by: f64 = LIMIT) -> f64 { by }
pub fn map(values: Vec<u32>, next: u32 -> Option<Options>) -> Vec<Options> {
    let out = Vec.new<Options>()
    for value in values { if next(value) is .Some(options) { out.push(options) } }
    out
}
/// @js types=Options name=lastOptions
/// @js types=gallery.files.Entry name=lastEntry
pub fn last<T: std.Clone>(items: Vec<T>) -> Option<T> {
    if items.len() == 0 { .None } else { .Some(items[items.len() - 1].clone()) }
}
`,
  // The same namespace in two more files. Their exports come in the order of the paths.
  "app/src/filters/a.blood": "namespace gallery.filters\npub fn zoom_in(n: u32) -> u32 { n * 2 }\n",
  "app/src/z.blood": `namespace gallery.filters
/// Counts in steps, with a state that Blood keeps.
/// @js class
pub struct Counter { priv total: u32 }
pub fn Counter.new(total: u32) -> Counter { Counter { total } }
/// @js iterator
pub fn Counter.step(mut counter: Counter) -> Option<u32> {
    if counter.total == 0 { return .None }
    counter.total -= 1
    .Some(counter.total)
}
pub fn Counter.join(mut counter: Counter, move other: Counter) -> u32 {
    counter.total += other.total
    counter.total
}
/// @js this
pub fn Counter.add(mut counter: Counter, n: u32) { counter.total += n }
`,
  // One file with several namespaces, and only one of them belongs to the exports.
  "app/src/files.blood": `/// @js export gallery.nothing
namespace gallery.files

/// @js error
@derive(Show)
pub enum Problem { Missing, TooLarge { max_size: u32 } }
pub struct Entry { pub file_name: str }
pub fn open(name: str) -> Result<File, Problem> {
    if name.len > 3 { .Err(.TooLarge { max_size: 3 }) } else { .Ok(File.new(name)) }
}
pub fn check(size: u32) -> u32 fails { Problem } {
    if size == 0 { fail .Missing }
    size
}
/// Has to be closed.
/// @js class
pub linear struct File { priv name: str }
pub fn File.new(name: str) -> File { File { name: name.clone() } }
pub fn File.entry(file: File) -> Entry { Entry { file_name: file.name.clone() } }
/// @js dispose
pub fn File.close(move file: File) { let File { name: _ } = move file }

namespace gallery.hidden
pub fn hidden() -> u32 { 1 }
pub struct Hidden { priv n: u32 }
pub fn Hidden.new() -> Hidden { Hidden { n: 1 } }

/// @js export
namespace gallery.files
pub fn rename(move file: File, name: str) -> File {
    let File { name: _ } = move file
    File.new(name)
}
`,
  // Blood does not build these.
  "app/src/filters/blur_tests.blood":
    "namespace gallery.filters\npub fn blur_twice(n: u32) -> u32 { n }\n",
  "app/src/tests/more.blood": "namespace gallery.filters\npub fn more(n: u32) -> u32 { n }\n",
  "lib/color/package.blood": 'Package { name: "color", caps: [] }',
  "lib/color/lib.blood": `/// @js camelCase
namespace color

/// A color on the screen.
pub struct Rgb { pub red: u8, pub green: u8, pub blue: u8 }
pub fn Rgb.to_hex(color: Rgb) -> str { "\${color.red}-\${color.green}-\${color.blue}" }
/// Names of colors.
pub struct Names {}
pub fn Names.find_all() -> Vec<str> { ["red", "green"] }
/// @js external
pub struct Brush { priv size: u32 }
pub fn Brush.new(size: u32 = DEFAULT) -> Brush { Brush { size } }
pub fn Brush.read(brush: Brush) -> u32 { brush.size }
priv const DEFAULT: u32 = 7
`,
}
const project = write(join(root, "project"), shared)
const entry = join(project, "app/src/api.blood")
let native, web, output
before(async () => {
  output = build({ entry, outDir: join(root, "native"), release: true })
  native = require(output.binary)
  const wasm = buildWasm({ entry, outDir: join(root, "web"), release: true })
  const { instantiate } = await import(pathToFileURL(wasm.esm))
  web = await instantiate(readFileSync(wasm.binary))
})

test("exports keep the order of the entry, of its lines and of the paths", () => {
  const names =
    "hangAll limit advance Picture LARGEST_WIDTH zoomIn blurAll sharpenPicture map lastOptions lastEntry Counter open check File rename Rgb Names Brush Edge Unused"
  assert.deepEqual(output.exports, names.split(" "))
  assert.deepEqual(Object.keys(native).sort(), names.split(" ").sort())
})

for (const runtime of ["native", "web"]) {
  const api = () => (runtime === "native" ? native : web)

  test(runtime + " reads defaults and conditions in the file of their function", () => {
    const { Picture, blurAll, hangAll, limit, sharpenPicture, zoomIn } = api()
    assert.equal(limit(), 1)
    assert.equal(sharpenPicture(), 1.5)
    assert.equal(zoomIn(4), 8)
    assert.equal(api().LARGEST_WIDTH, 99)
    const picture = new Picture()
    assert.equal(picture.doubleWidth(), 4)
    assert.throws(() => new Picture(100), {
      code: "ERR_BLOOD_REQUIRES",
      message: "Call new Picture() only when `check(width)`.",
    })
    assert.equal(blurAll(picture), 6)
    assert.equal(blurAll(picture, { blurRadius: 2, edge: "Wrap" }), 8)
    assert.throws(() => blurAll(picture, { blurRadius: 10 }), { code: "ERR_BLOOD_REQUIRES" })
    assert.deepEqual(
      hangAll(Uint32Array.of(3, 4)).map((one) => one.doubleWidth()),
      [6, 8],
    )
  })

  test(runtime + " gives every class the methods of its own file", () => {
    const { Brush, Counter, File, Picture, advance, open, rename } = api()
    const picture = new Picture(1, "sea")
    picture.title += "side"
    assert.equal(picture.title, "seaside")
    const counter = new Counter(1)
    const other = new Counter(2)
    assert.equal(counter.join(other), 3)
    assert.throws(() => other.next(), { code: "ERR_BLOOD_DISPOSED" })
    assert.equal(advance(counter, 2), 4)
    assert.throws(() => advance(new Picture(), 2), { code: "ERR_INVALID_ARG_TYPE" })
    assert.deepEqual([...counter], [3, 2, 1, 0])
    const file = open("a")
    assert.ok(file instanceof File)
    assert.deepEqual(file.entry(), { fileName: "a" })
    const renamed = rename(file, "b")
    assert.throws(() => file.entry(), { code: "ERR_BLOOD_DISPOSED" })
    assert.deepEqual(renamed.entry(), { fileName: "b" })
    renamed.dispose()
    assert.throws(() => renamed.entry(), { code: "ERR_BLOOD_DISPOSED" })
    assert.equal(Brush.read(Brush()), 7)
  })

  test(runtime + " passes types, failures, callbacks and generics of these files", () => {
    const { Names, Rgb, check, lastEntry, lastOptions, map, open } = api()
    assert.equal(Rgb.toHex({ red: 1, green: 2, blue: 3 }), "1-2-3")
    assert.deepEqual(Names.findAll(), ["red", "green"])
    assert.throws(() => open("long"), { code: "TooLarge", value: { maxSize: 3 } })
    assert.throws(() => check(0), { code: "Missing" })
    assert.deepEqual(
      map(Uint32Array.of(1, 2, 3), (n) => (n === 2 ? null : { blurRadius: n })),
      [
        { blurRadius: 1, edge: "Clamp" },
        { blurRadius: 3, edge: "Clamp" },
      ],
    )
    assert.deepEqual(lastOptions([{ blurRadius: 1 }, {}]), { blurRadius: 1.5, edge: "Clamp" })
    assert.deepEqual(lastEntry([{ fileName: "a" }]), { fileName: "a" })
    assert.deepEqual(api().Edge, { Clamp: "Clamp", Wrap: "Wrap" })
    assert.deepEqual(api().Unused, { Zero: 0, One: 1 })
  })
}

test("declarations have the documentation of every file", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  for (const text of [
    "/**\n * A picture on the wall.\n */\nexport declare class Picture {\n  /**\n   * Hang a picture.\n   * Requires `check(width)`.\n   */\n  constructor(width?: number, title?: string)\n",
    "/**\n * Names of colors.\n */\nexport declare const Names: {\n  findAll(): string[]\n}\n",
    "/**\n * Blur a picture.\n * Requires `check(options.blur_radius)`.\n */\nexport declare function blurAll(picture: Picture, options?: Options): number\n",
    "/**\n * @throws {Problem}\n */\nexport declare function open(name: string): File\n",
  ])
    assert.ok(types.includes(text), text)
  assert.doesNotMatch(types, /gallery|color\.|secret|hidden|more|Twice|MARKED/i)
})

test("other files can use services and worker threads", async () => {
  const files = {
    "workspace.blood": 'Workspace { members: ["app", "disk"] }',
    "app/package.blood": 'Package { name: "jobs", caps: [.Fs] }',
    // The entry holds nothing but the lines, and uses no name of the other package.
    "app/api.blood": "/// @js export jobs.workers disk\nnamespace jobs.api\n",
    "app/workers.blood": `namespace jobs.workers
/// @js portable
pub struct Total { priv sum: u32 }
pub fn Total.new(sum: u32 = START) -> Total { Total { sum } }
/// @js async
pub fn Total.add(mut total: Total, n: u32 = START) -> u32 { total.sum += n; total.sum }
priv const START: u32 = 5
/// @js await
pub fn ask(n: u32, next: u32 -> u32) -> u32 { next(n) + START }
pub fn slow(n: u32) -> u32 requires n < START { n }
`,
    "disk/package.blood": 'Package { name: "disk", caps: [.Fs] }',
    "disk/lib.blood": `namespace disk
/// @js async
pub fn size(path: str) -> u64 needs { std.sys.Fs } fails { std.sys.IoError } { std.sys.Fs.read(path)?.len() }
`,
  }
  const entry = join(write(join(root, "jobs"), files), "app/api.blood")
  const { binary } = build({ entry, outDir: join(root, "jobs-out"), async: ["slow"] })
  const { Total, ask, size, slow } = require(binary)
  const total = new Total()
  assert.equal(await total.add(), 10)
  assert.equal(await ask(1, async (n) => n * 2), 7)
  assert.equal(await slow(4), 4)
  await assert.rejects(slow(5), { code: "ERR_BLOOD_REQUIRES" })
  assert.equal(await size(entry), BigInt(files["app/api.blood"].length))
  await assert.rejects(size(root), { code: "EISDIR", path: root })
  // The package of the entry names everything that the addon can do.
  write(join(root, "jobs"), { "app/package.blood": 'Package { name: "jobs", caps: [] }' })
  assert.throws(() => build({ entry, outDir: join(root, "jobs-out") }), {
    code: "ERR_BLOOD_PROJECT",
    message: "Add .Fs to the caps in package.blood. 'size' needs std.sys.Fs.",
  })
})

test("files that Blood treats as tests export nothing", () => {
  const file = (name) => `namespace app.parts\npub fn ${name}() -> u32 { 1 }\n`
  const dir = write(join(root, "tested"), {
    "package.blood": 'Package { name: "app", caps: [], src: "tests" }',
    "tests/api.blood": "/// @js export app.parts\nnamespace app.api\n",
    "tests/specs.blood": file("specs"),
    "tests/test.blood": file("test_one"),
    "tests/a_tests.blood": file("plural"),
    "tests/a_test.blood": file("singular"),
    "tests/a_spec.blood": file("spec"),
    "tests/tests.blood": file("alone"),
    "tests/deep/tests/b.blood": file("deep"),
  })
  const entry = join(dir, "tests/api.blood")
  const { exports } = build({ entry, outDir: join(root, "tested-out") })
  assert.deepEqual(exports, ["specs", "test_one"])
})

test("mistakes name the file that contains them", () => {
  const start = "/// @js export bad.model\nnamespace bad.api\n"
  const model = "namespace bad.model\n"
  const only = "Use only `/// @js camelCase` and `/// @js export image.filters` above a namespace."
  let serial = 0
  for (const [files, at, message] of [
    [
      { "a.blood": start },
      "a.blood:1:1",
      "No other file of this project has `namespace bad.model`.",
    ],
    [
      { "a.blood": "/// @js camelCase\n/// @js export\nnamespace bad.api\n", "b.blood": model },
      "a.blood:2:1",
      "No other file of this project has `namespace bad.api`.",
    ],
    [
      { "a.blood": "/// @js export bad.model, bad.view\nnamespace bad.api\n", "b.blood": model },
      "a.blood:1:1",
      only,
    ],
    [{ "a.blood": "/// @js camelCase all\nnamespace bad.api\n" }, "a.blood:1:1", only],
    [{ "a.blood": start, "b.blood": "/// @js exports\n" + model }, "b.blood:1:1", only],
    [
      {
        "a.blood": start + "pub fn f() { }",
        "b.blood": model + "pub fn e() { }\npub fn f() { }",
      },
      "b.blood:3:8",
      "Duplicate export 'f'. Rename one of them with `/// @js name=`.",
    ],
    [
      {
        "a.blood": start,
        "b.blood": model + "pub fn f() { }",
        "c.blood": model + "pub fn f() { }",
      },
      "c.blood:2:8",
      "Duplicate export 'f'. Rename one of them.",
    ],
    [
      { "a.blood": start, "b.blood": model + "/// @js async\npriv fn f() { }" },
      "b.blood:2:1",
      /^Nothing uses this `@js` line\./,
    ],
    [
      { "a.blood": start, "b.blood": model + "/// @js nmae=x\npub fn f() { }" },
      "b.blood:2:1",
      /^Use `\/\/\/ @js async name=publicName` with a valid JS name\./,
    ],
    [
      { "a.blood": start, "b.blood": model + "pub fn f(a: Typo) { }" },
      "b.blood:2:13",
      /^Unsupported parameter type 'Typo'\./,
    ],
    [
      {
        "a.blood": start,
        "b.blood":
          model +
          "pub struct A { priv n: u8 }\npub fn A.new() -> A { A { n: 1 } }\n/// @js set name=n\npub fn A.write(mut a: A, n: u8) { a.n = n }",
      },
      "b.blood:5:8",
      "Define a getter for 'A.n' with the same type as its setter.",
    ],
    [
      {
        "a.blood": "/// @js export bad.view\nnamespace bad.api\npub fn f(a: bad.model.A) { }",
        "b.blood": model + "pub struct A { a: u8 }\n\nnamespace bad.view\n",
      },
      "b.blood:2:16",
      "Expose every field of 'bad.model.A' with pub. For a class, also put `/// @js export bad.model` above the namespace of the entry.",
    ],
  ]) {
    const manifest = { "package.blood": 'Package { name: "bad", caps: [] }' }
    const dir = write(join(root, "bad" + serial++), { ...manifest, ...files })
    assert.throws(
      () => generateTypes({ entry: join(dir, "a.blood") }),
      (error) => {
        assert.ok(error.message.startsWith(join(dir, at) + ": "), error.message)
        const text = error.message.slice(join(dir, at).length + 2)
        if (typeof message === "string") assert.equal(text, message)
        else assert.match(text, message)
        return true
      },
    )
  }
  const alone = join(write(join(root, "no-package"), { "a.blood": start }), "a.blood")
  assert.throws(() => generateTypes({ entry: alone }), {
    message: `${alone}:1:1: Add a \`package.blood\` above this file to export from others.`,
  })
})

test("types --watch exports the functions of a new file", { timeout: 60_000 }, async (t) => {
  const dir = write(join(root, "watched"), {
    "package.blood": 'Package { name: "watched", caps: [] }',
    "api.blood": "/// @js export\nnamespace watched\n",
    "a.blood": "namespace watched\npub fn a() { }\n",
  })
  const child = spawn(process.execPath, [cli, "types", "api.blood", "--watch"], { cwd: dir })
  t.signal.addEventListener("abort", () => child.kill(), { once: true })
  const exit = once(child, "exit")
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function functions() {
    for (;;) {
      const { done, value } = await output.next()
      assert.equal(done, false)
      if (!value.startsWith("Wrote ")) continue
      const types = readFileSync(join(dir, "api.d.blood.ts"), "utf8")
      return [...types.matchAll(/function (\w+)/g)].map(([, name]) => name)
    }
  }
  try {
    assert.deepEqual(await functions(), ["a"])
    write(dir, { "b.tmp": "namespace watched\npub fn b() { }\n" })
    renameSync(join(dir, "b.tmp"), join(dir, "b.blood"))
    assert.deepEqual(await functions(), ["a", "b"])
  } finally {
    child.kill()
    await exit
  }
})
