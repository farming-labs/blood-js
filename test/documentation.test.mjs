import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import ts from "typescript"
import { build, generateTypes } from "@farming-labs/blood-js"
import { renderWasmLoaders } from "../dist/loaders.js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-documentation-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const source = `namespace gallery

/// An image on the page.
/// @since 1.2 */ with frames
@derive(Show)
pub struct Image {
    /// Where to load the image from.
    pub url: str,
    /// How to fit the image into its frame.
    ///
    /// The browser crops with \`Cover\`.
    pub fit: Fit = .Cover
    // A plain comment.
    pub frame: Frame = .{},
}

pub struct Frame {
    /// The width in pixels.
    /// @deprecated Use the height.
    pub width: u32 = 320, pub height: u32 = 200
}

/// How an image fills its frame.
/// @remarks Stretching changes the proportions.
@derive(Copy, Show)
pub enum Fit {
    /// Fill the frame and crop the rest.
    Cover,
    /// Show the whole image.
    /// @deprecated Use Cover.
    Contain,
    Stretch,
}

@derive(Copy)
/// @js enum number
pub enum Level {
    /// Nothing to do.
    Low
    High
}

/// The state of a request.
/// @js enum
@derive(Copy)
pub enum State { Open, Closed }

/// Something that happened.
pub enum Event {
    /// Nothing happened.
    Idle
    /// An image arrived.
    Loaded(Image)
    Moved {
        /// The distance from the left.
        x: i32,
        /// The distance from the top.
        /// It can be negative.
        y: i32,
    }
}

/// @js union
pub enum Input {
    /// Parsed as Markdown.
    Text(str)
    /// Draws an empty line.
    Nothing
}

/// A cursor over the images.
/// Loop over it once.
pub struct Cursor { priv next: u32 }
/// Start at the first image.
pub fn Cursor.new() -> Cursor { Cursor { next: 0 } }
/// @js iterator
/// Return the next number.
pub fn Cursor.step(mut cursor: Cursor) -> Option<u32> { cursor.next += 1; .Some(cursor.next) }

/// A lock that Blood owns.
/// @js external
pub struct Lock { priv open: bool }
/// Create a closed lock.
pub fn Lock.new() -> Lock { Lock { open: false } }

/// A receipt without a constructor.
/// @js class
pub struct Receipt { priv id: u32 }

/// Load an image.
/// @deprecated Use the browser.
pub fn load(image: Image, mut cursor: Cursor) -> Image { image.clone() }
pub fn handle(event: Event, level: Level = .Low) -> Event { event.clone() }
pub fn draw(input: Input) -> State { .Open }
pub fn receipt() -> Receipt { Receipt { id: 1 } }
`

// Ask TypeScript for the text that an editor shows on the last name of each line.
function hover(lines) {
  const file = join(dir, "consumer.mts")
  const head = `
import { Cursor, Level, Lock, Receipt, State, load, type Event, type Fit, type Image, type Input, type $Image } from "./native.js"
import type { Bindings } from "./web.js"
declare const api: Bindings
declare const loaded: $Image
`
  const text = head + lines.join("\n") + "\n"
  const read = (path) => (path === file ? text : ts.sys.readFile(path))
  const service = ts.createLanguageService({
    ...ts.sys,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    readFile: read,
    fileExists: (path) => path === file || ts.sys.fileExists(path),
    getScriptFileNames: () => [file],
    getScriptVersion: () => "1",
    getScriptSnapshot: (path) => {
      const content = read(path)
      return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
    },
    getCurrentDirectory: () => dir,
    getCompilationSettings: () => ({
      strict: true,
      module: ts.ModuleKind.NodeNext,
      target: ts.ScriptTarget.ESNext,
      types: [],
    }),
    getDefaultLibFileName: ts.getDefaultLibFilePath,
  })
  const problems = service.getSemanticDiagnostics(file)
  assert.deepEqual(
    problems.map((problem) => ts.flattenDiagnosticMessageText(problem.messageText, "\n")),
    [],
  )
  let end = head.length
  return lines.map((line) => {
    const info = service.getQuickInfoAtPosition(file, end + line.search(/\w\W*$/))
    end += line.length + 1
    return [
      ts.displayPartsToString(info.documentation),
      ...(info.tags ?? []).map((tag) => `@${tag.name} ${ts.displayPartsToString(tag.text)}`),
    ]
  })
}

test("an editor shows the documentation of types, fields, variants and classes", () => {
  const entry = join(dir, "gallery.blood")
  writeFileSync(entry, source)
  const types = generateTypes({ entry })
  writeFileSync(join(dir, "native.d.ts"), types)
  const web = renderWasmLoaders(parseModule(source), "gallery.wasm")
  writeFileSync(join(dir, "web.d.ts"), web["index.d.ts"])
  const fit = [
    "How an image fills its frame.",
    '- `"Cover"`: Fill the frame and crop the rest.',
    '- `"Contain"`: Show the whole image.',
    "  \\@deprecated Use Cover.",
  ].join("\n")
  const event = [
    "Something that happened.",
    '- `"Idle"`: Nothing happened.',
    '- `"Loaded"`: An image arrived.',
  ].join("\n")
  const width = ["The width in pixels.", "@deprecated Use the height."]
  const expected = {
    "declare let image: Image": ["An image on the page.", "@since 1.2 *\\/ with frames"],
    "declare let result: $Image": [
      "`Image` as Blood returns it, with every field.\nAn image on the page.",
      "@since 1.2 *\\/ with frames",
    ],
    "loaded.url": ["Where to load the image from."],
    "loaded.fit": ["How to fit the image into its frame.\n\nThe browser crops with `Cover`."],
    "loaded.frame": [""],
    "loaded.frame.width": width,
    "loaded.frame.height": [""],
    "image.frame!.width": width,
    "declare let fit: Fit": [fit, "@remarks Stretching changes the proportions."],
    "declare let event: Event": [event],
    'event = { tag: "Moved", value: { y: 1, x': ["The distance from the left."],
    ": 2 } }; declare let input: Input": [
      "- `string`: Parsed as Markdown.\n- `null`: Draws an empty line.",
    ],
    "Level.Low": ["Nothing to do."],
    "Level.High": [""],
    "declare let level: typeof Level": ["- `Level.Low`: Nothing to do."],
    State: ["The state of a request."],
    "declare let cursor: Cursor": ["A cursor over the images.\nLoop over it once."],
    "cursor = new Cursor()": ["Start at the first image."],
    "cursor.next()": ["Return the next number."],
    "declare let lock: Lock": ["A lock that Blood owns."],
    "lock = Lock()": ["Create a closed lock."],
    Receipt: ["A receipt without a constructor."],
    load: ["Load an image.\nMutates cursor in place.", "@deprecated Use the browser."],
    "api.Cursor": ["A cursor over the images.\nLoop over it once."],
    "api.Lock": ["A lock that Blood owns."],
    "api.Receipt": ["A receipt without a constructor."],
    "api.State": ["The state of a request."],
    "api.Level.Low": ["Nothing to do."],
    "api.load": ["Load an image.\nMutates cursor in place.", "@deprecated Use the browser."],
  }
  assert.deepEqual(
    Object.fromEntries(
      hover(Object.keys(expected)).map((text, i) => [Object.keys(expected)[i], text]),
    ),
    expected,
  )
  assert.doesNotMatch(types, /@js|plain comment/)
  // Documentation belongs to the declarations, not to the code that an app ships.
  assert.doesNotMatch(web["index.js"], /pixels|first image|Parsed as/)
  const output = build({ entry, outDir: join(dir, "native") })
  assert.equal(readFileSync(output.types, "utf8"), types)
})

test("a type without documentation keeps its short form", () => {
  const entry = join(dir, "plain.blood")
  writeFileSync(
    entry,
    `namespace plain
/// @js enum
pub enum State { Open, Closed }
pub struct Point { pub x: i32, pub y: i32 }
pub enum Shape { Dot, Line { from: Point, to: Point } }
pub fn draw(shape: Shape) -> State { .Open }
`,
  )
  const types = generateTypes({ entry })
  assert.doesNotMatch(types, /\/\*\*/)
  assert.match(types, /const State: \{ readonly Open: "Open"; readonly Closed: "Closed" \}\n/)
  assert.match(types, /\{ tag: "Line"; value: \{ from: Point; to: Point \} \}\n/)
  assert.match(types, /interface Point \{\n {2}x: number\n {2}y: number\n\}\n/)
})
