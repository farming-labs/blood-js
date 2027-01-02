import { isDeepStrictEqual } from "node:util"
import {
  errorClasses,
  isDate,
  isNumeric,
  instancesOf,
  plainName,
  requiresOwnerThread,
  isOpaque,
  isScalar,
  iteratorNames,
  nameOf,
  partsOf,
  referenceNames,
  enumKeys,
  forwards,
  jsonVector,
  services,
  libraryErrors,
  type RecordType,
  type EnumType,
  type RefinedType,
  type TaggedType,
  type UnionKind,
  type BloodFunction,
  type BloodModule,
  type BloodType,
  type ClassType,
  type RecursiveType,
  type Service,
  type Helper,
  type ErrorClass,
  type ErrorPart,
  type ErrorType,
  type Collection,
  type Parameter,
  type Member,
} from "./types.js"

// The type that JavaScript sees instead of a box or a transparent struct.
function visible(type: BloodType): BloodType {
  if (typeof type === "string") return type
  if (type.kind === "box") return visible(type.inner)
  return type.kind === "record" && type.transparent ? visible(type.fields[0]!.type) : type
}

// A set and a constant can only hold a single value that never changes.
function isSingle(type: BloodType): boolean {
  if (typeof type === "string") return type === "str" || isScalar(type)
  if (type.kind === "record" && type.transparent) return isSingle(type.fields[0]!.type)
  return type.kind === "enum" || type.kind === "refined"
}

function unionKind({ named, fields }: TaggedType["variants"][number]): UnionKind | undefined {
  if (!fields.length) return "null"
  if (named || fields.length > 1) return "object"
  const payload = visible(fields[0]!.type)
  const type = typeof payload === "object" && payload.kind === "refined" ? payload.base : payload
  if (typeof type === "object") {
    if (type.kind === "enum") return type.numbers ? "number" : "string"
    if (
      type.kind === "option" ||
      ((type.kind === "tagged" || type.kind === "recursive") && type.union) ||
      ((type.kind === "list" || type.kind === "class") && type.optional)
    )
      return
    return "object"
  }
  if (type === "str" || type === "UTF16String" || type === "Latin1String") return "string"
  if (type === "bool") return "boolean"
  if (type === "i64" || type === "u64" || type === "JSBigInt") return "bigint"
  if (isNumeric(type)) return "number"
  if (type === "JSNull") return "null"
  if (type === "JSUndefined") return "undefined"
  if (type === "JSSymbol") return "symbol"
  if (
    type.startsWith("Vec<") ||
    type === "ArrayBuffer" ||
    type === "DataView" ||
    type === "Uint8ClampedArray" ||
    isDate(type)
  )
    return "object"
}

type Token = { text: string; start: number; end?: number; docs?: Token[]; linear?: true }
type Fail = (start: number, message: string) => never
export interface SourceFile {
  filename: string
  source: string
}

const reserved = new Set(
  (
    "arguments await break case catch class const continue debugger default delete do else enum eval " +
    "export extends false finally for function if implements import in instanceof interface let new " +
    "null package private protected public return static super switch this throw true try typeof var " +
    "void while with yield"
  ).split(" "),
)

const builtinTypes = new Set(
  "any bigint boolean never number object string symbol undefined unknown".split(" "),
)

const reservedExports = new Set(["then", "__proto__", "__esModule"])
export function isExportName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z_]\w*$/.test(value) &&
    value !== "_" &&
    !reserved.has(value) &&
    !reservedExports.has(value)
  )
}

// JavaScript can read a property or a variant by a name that is no identifier, such as `content-type`.
export function isMemberName(value: unknown): value is string {
  return (
    typeof value === "string" && /^[\p{L}\p{N}_$@#:./+-]+$/u.test(value) && value !== "__proto__"
  )
}

// The spellings of a variant in JavaScript, built from the words of its name in Blood.
const spellings: Record<string, (words: string[]) => string> = {
  lowercase: (words) => words.join("").toLowerCase(),
  UPPERCASE: (words) => words.join("").toUpperCase(),
  camelCase: (words) =>
    words
      .join("-")
      .toLowerCase()
      .replace(/-(.)/g, (_, next: string) => next.toUpperCase()),
  snake_case: (words) => words.join("_").toLowerCase(),
  SCREAMING_SNAKE_CASE: (words) => words.join("_").toUpperCase(),
  "kebab-case": (words) => words.join("-").toLowerCase(),
}
// `HTTPError` has the words `HTTP` and `Error`. A number belongs to the word in front of it.
function wordsOf(name: string) {
  return name.match(/[A-Z]+(?![a-z])\d*|[A-Z]?[a-z]+\d*|\d+/g) ?? [name]
}

// Only the declaration tokens cross into binding generation. The compiler checks the bodies.
// Every documentation line also goes into `comments`, attached to a token or not.
function scan(source: string, fail: Fail, comments: Token[] = []): Token[] {
  const tokens: Token[] = []
  let docs: Token[] = []
  const token = /\s+|\/\/[^\r\n]*|\/\*|r(#*)"|[bc]"|"""|(?:r#)?[A-Za-z_]\w*|\d\w*|->|./sy
  let cursor = 0

  function skipString(open: string, start: number) {
    const quote = open === '"""' ? open : open.slice(-1)
    while (cursor < source.length) {
      if (source.startsWith(quote, cursor)) {
        cursor += quote.length
        return
      }
      if (source[cursor] === "\\") {
        cursor += 2
      } else if (open[0] === '"' && source.startsWith("$$", cursor)) {
        cursor += 2
      } else if (open[0] === '"' && source.startsWith("${", cursor)) {
        cursor += 2
        scanCode(cursor - 1)
      } else {
        cursor++
      }
    }
    fail(start, "Unterminated literal. Close the quote.")
  }

  function scanCode(interpolation?: number) {
    const braces: number[] = []
    while (cursor < source.length) {
      const start = cursor
      token.lastIndex = start
      const match = token.exec(source)!
      const text = match[0]
      cursor = token.lastIndex
      // Blood attaches documentation on its own line to the next token, unless a blank line follows.
      if (/^\s/.test(text)) {
        if (/\n[^\n]*\n/.test(text)) docs = []
        continue
      }
      if (text.startsWith("//")) {
        if (!/^\/\/\/(?!\/)/.test(text)) continue
        const line = { text, start }
        comments.push(line)
        if (!source.slice(source.lastIndexOf("\n", start) + 1, start).trim()) docs.push(line)
        continue
      }
      const above = docs
      if (above.length) docs = []
      if (text === "/*") fail(start, "Use // for Blood comments.")
      if (text === "}") {
        if (braces.pop() !== undefined) {
          if (!braces.length && interpolation === undefined) tokens.at(-1)!.end = start
          continue
        }
        if (interpolation !== undefined) return
        fail(start, "Unexpected } at the top level.")
      }
      const outer = !braces.length && interpolation === undefined
      if (outer) tokens.push({ text, start, ...(above.length && { docs: above }) })
      if (text === "{") {
        braces.push(start)
      } else if (match[1] !== undefined) {
        const close = '"' + match[1]
        const end = source.indexOf(close, cursor)
        if (end < 0) fail(start, `Unterminated raw string. Close it with ${close}.`)
        cursor = end + close.length
      } else if (text.endsWith('"') || text === "'") {
        skipString(text, start)
      }
      if (outer && text !== "{") tokens.at(-1)!.end = cursor
    }
    const unclosed = braces.pop() ?? interpolation
    if (unclosed !== undefined) fail(unclosed, "Unclosed block. Add the missing }.")
  }

  scanCode()
  return withoutModifiers(withoutAttributes(tokens))
}

// Everything after `pub` stands at the same place in a linear type as in any other.
function withoutModifiers(tokens: Token[]) {
  return tokens.flatMap((token, i) => {
    const next = tokens[i + 1]?.text
    if (token.text === "linear" && (next === "struct" || next === "enum")) return []
    return tokens[i - 1]?.text === "linear" && /^(?:struct|enum)$/.test(token.text)
      ? [{ ...token, linear: true as const }]
      : [token]
  })
}

// Only Blood reads an attribute, such as `@derive(Show)` or `@std.Json(omit_empty)`. Documentation
// can stand above or below one and belongs to the next declaration, field or variant.
function withoutAttributes(tokens: Token[]) {
  const rest: Token[] = []
  for (let i = 0; i < tokens.length; i++) {
    const first = i
    while (tokens[i]?.text === "@") {
      i += 2
      while (tokens[i]?.text === ".") i += 2
      if (tokens[i]?.text !== "(") continue
      for (let depth = 0; i < tokens.length;) {
        const { text } = tokens[i++]!
        if (text === "(") depth++
        else if (text === ")" && !--depth) break
      }
    }
    const token = tokens[i]
    const docs = tokens.slice(first, i + 1).flatMap(({ docs = [] }) => docs)
    if (token) rest.push(docs.length ? { ...token, docs } : token)
  }
  return rest
}

type Settings = {
  alias?: string
  constant?: boolean
  access?: Member["access"]
  iterator?: boolean
  chain?: boolean
  dispose?: boolean
  async?: boolean
  awaited?: boolean
  queue?: boolean
  tasks?: boolean
  externalBuffer?: boolean
  eager?: boolean
  types?: Token
  template?: string
  returns?: string
  inputs?: Map<string, { text: string; start: number }>
}

function vectorElement(type: BloodType) {
  if (typeof type !== "string" || !type.startsWith("Vec<")) return
  const element = type.slice(4, -1)
  return isNumeric(element) ? element : undefined
}

function sliceElement(type: BloodType) {
  if (typeof type !== "string" || !type.startsWith("[")) return
  const element = type.slice(1, -1)
  return isNumeric(element) ? element : undefined
}

function isOptional(type: BloodType) {
  return typeof type === "string"
    ? type.startsWith("Option<")
    : type.kind === "option" || ((type.kind === "list" || type.kind === "class") && !!type.optional)
}

// The words of an `@js` line, or undefined for ordinary documentation.
function directive({ text }: Token) {
  const match = /^\/\/\/\s*@js(?:\s(.*))?$/.exec(text)
  return match ? (match[1] ?? "").trim().split(/\s+/) : undefined
}

// These settings only change the declarations. The TypeScript in one takes the rest of its line.
function typeLine({ text }: Token) {
  const match = /^\/\/\/\s*@js\s+(template|param|returns|type)(?:\s+(.*?))?\s*$/.exec(text)
  return match ? { word: match[1]!, text: match[2] ?? "" } : undefined
}

// Brackets and quotes have to match, or the text could end the declaration around it.
function isTypeText(text: string, several = false) {
  const open: string[] = []
  const closing: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" }
  for (const [part] of text.matchAll(/=>|\/[/*]|(["'`])(?:\\.|(?!\1).)*\1|["'`()[\]{}<>;,]/g)) {
    if (part === "=>" || /^["'`]./.test(part)) continue
    if (closing[part]) open.push(closing[part])
    else if (/^[)\]}>]$/.test(part)) {
      if (open.pop() !== part) return false
    } else if (!/^[;,]$/.test(part) || !(open.length || (several && part === ","))) return false
  }
  return !!text && !open.length
}

// The other documentation lines go into the declarations.
function prose(comments: Token[] = []) {
  return comments
    .filter((comment) => !directive(comment))
    .map(({ text }) => text.slice(3).replace(/^\s/, "").trimEnd())
}

function annotation(comments: Token[], start: number, fail: Fail) {
  const ordinary: Settings = {}
  const bindings: Settings[] = []
  for (const comment of comments) {
    const words = directive(comment)
    if (!words) continue
    const typed = typeLine(comment)
    if (typed) {
      declareType(ordinary, typed.word, typed.text, comment.start, fail)
      continue
    }
    const settings: Settings = words.some((word) => word.startsWith("types=")) ? {} : ordinary
    for (const word of words) {
      if (word === "async" && !settings.async) settings.async = true
      else if (word === "await" && !settings.awaited) settings.awaited = true
      else if (word === "external" && !settings.externalBuffer) settings.externalBuffer = true
      else if (word === "eager" && !settings.eager) settings.eager = true
      else if (word === "queue" && !settings.queue) settings.queue = true
      else if (word === "tasks" && !settings.tasks) settings.tasks = true
      else if (word === "const" && !settings.constant) settings.constant = true
      else if (word === "iterator" && !settings.iterator) settings.iterator = true
      else if (word === "this" && !settings.chain) settings.chain = true
      else if (word === "dispose" && !settings.dispose) settings.dispose = true
      else if ((word === "get" || word === "set") && !settings.access) settings.access = word
      else if (/^name=(?!_$)[A-Za-z_]\w*$/.test(word) && !settings.alias)
        settings.alias = word.slice(5)
      else if (word.startsWith("types=") && !settings.types) {
        const text = word.slice(6)
        const offset = comment.start + comment.text.indexOf(word) + 6
        if (!/^[\w<>()[\],.;]+$/.test(text))
          fail(offset, "Use concrete Blood types in `types=`, separated by commas without spaces.")
        settings.types = { text, start: offset, end: offset + text.length }
      } else
        fail(
          comment.start,
          "Use `/// @js async name=publicName` with a valid JS name. Use `await` for Promise callbacks, `async queue` for callbacks without an answer, `async tasks` for parallel work, `types=` on generics, `get` and `set` on properties, `iterator`, `this` or `dispose` on a class method or `const` on a constant. Specify each setting once.",
        )
    }
    if (settings.types) bindings.push(settings)
  }
  if (bindings.length && Object.keys(ordinary).length)
    fail(start, "Put every setting for each specialization on its own `@js types=` line.")
  return { docs: prose(comments), bindings: bindings.length ? bindings : [ordinary] }
}

function declareType(into: Settings, word: string, text: string, start: number, fail: Fail) {
  if (word === "template") {
    if (into.template || !isTypeText(text, true))
      fail(start, "Use `/// @js template T` once, with the TypeScript type parameters.")
    into.template = text
  } else if (word === "returns") {
    if (into.returns || !isTypeText(text))
      fail(start, "Use `/// @js returns T[]` once, with a complete TypeScript type.")
    into.returns = text
  } else if (word === "param") {
    const [, name = "", type = ""] = /^(?:r#)?(\w+)\s*:\s*(.*)$/.exec(text) ?? []
    into.inputs ??= new Map()
    if (!name || into.inputs.has(name) || !isTypeText(type))
      fail(
        start,
        "Use `/// @js param items: T[]` once for a parameter, with a complete TypeScript type.",
      )
    into.inputs.set(name, { text: type, start })
  } else
    fail(start, "Put `@js type` above a field. Use `@js param` and `@js returns` above a function.")
}

/**
 * Read the public functions of an entry. `others` are the other sources of its project, which can
 * declare their types and more exports. The first group is the package of the entry.
 */
export function parseModule(
  source: string,
  filename = "entry.blood",
  others: () => SourceFile[][] = () => [],
): BloodModule {
  const fail: Fail = (start, message) => {
    const prefix = source.slice(0, start)
    const line = prefix.split("\n").length
    const column = start - prefix.lastIndexOf("\n")
    throw new SyntaxError(`${filename}:${line}:${column}: ${message}`)
  }
  const comments: Token[] = []
  let tokens = scan(source, fail, comments)
  let unused = new Set(comments.filter(directive).map((line) => line.start))
  const functions: BloodFunction[] = []
  const helpers: Helper[] = []
  // The namespace of the entry, and that of the declaration being read.
  let home = ""
  let namespace = ""
  let camelCase = false
  let cursor = 0
  const peek = () => tokens[cursor]?.text
  let limit = source.length
  const error = (message: string) => fail(tokens[cursor]?.start ?? limit, message)

  // The place of a declaration. Names and errors belong to its file and its namespace.
  type Place = SourceFile & {
    tokens: Token[]
    unused: Set<number>
    namespace: string
    camelCase: boolean
  }
  // One namespace in another file, with the end of its source and its `@js` lines.
  type Part = Place & { end: number; lines: number[] }
  const here = (): Place => ({ source, filename, tokens, unused, namespace, camelCase })
  function within<T>(place: Place, read: () => T): T {
    const outer = { ...here(), cursor, limit }
    ;({ source, filename, tokens, unused, namespace, camelCase } = place)
    const value = read()
    ;({ source, filename, tokens, unused, namespace, camelCase, cursor, limit } = outer)
    return value
  }

  function take(text: string) {
    if (peek() !== text) return false
    cursor++
    return true
  }

  function expect(text: string) {
    if (!take(text)) error(`Expected '${text}'. Found ${peek() ?? "end of file"}.`)
  }

  function name(kind: "namespace" | "function" | "method" | "parameter" | "field") {
    const id = peek() ?? ""
    const word = kind === "namespace" ? id : plainName(id)
    if (!/^[A-Za-z_]\w*$/.test(word) || word === "_") {
      error(`Expected a ${kind} name. Use a plain identifier.`)
    }
    // JavaScript accepts any word as a property, such as `default` or `delete`.
    if (
      ((kind === "function" || kind === "parameter") && reserved.has(word)) ||
      ((kind === "function" || kind === "method") && reservedExports.has(word))
    ) {
      error(`Rename '${word}'. This name is reserved in JavaScript modules.`)
    }
    cursor++
    return id
  }

  const wrappers = {
    opaque: ["JSValue", "pub slot: u64"],
    symbol: ["JSSymbol", "pub slot: u64"],
    bigint: ["JSBigInt", "pub slot: u64"],
    object: ["JSObject", "pub slot: u64"],
    global: ["JSGlobal", "pub slot: u64"],
    null: ["JSNull", "pub slot: u64"],
    undefined: ["JSUndefined", "pub slot: u64"],
    date: ["JSDate", "pub milliseconds: i64"],
    reference: ["JSReference", "pub slot: u64"],
    latin1: ["Latin1String", "pub bytes: Vec<u8>"],
    utf16: ["UTF16String", "pub units: Vec<u16>"],
    path: ["FilePath", "pub text: str"],
    arraybuffer: ["ArrayBuffer", "pub bytes: Vec<u8>"],
    dataview: ["DataView", "pub bytes: Vec<u8>"],
    clamped: ["Uint8ClampedArray", "pub bytes: Vec<u8>"],
  } as const
  // The wrappers in the sources, and the names that JavaScript values have in the generators.
  const wrapperNames = new Set<unknown>(Object.values(wrappers).map(([name]) => name))
  const marked = new Map<string, string>()
  const externals = new Set<string>()
  const portable = new Set<string>()
  const transparent = new Map<string, number>()
  const classNames = new Set<string>()
  // Blood gives each of these values one owner, which has to end it.
  const linear = new Set<string>()
  // The other types with public functions. JavaScript finds these on an object.
  const grouped = new Set<string>()
  const unions = new Map<string, number>()
  const tags = new Map<string, { name: string; start: number }>()
  const cases = new Map<string, { spell: (words: string[]) => string; start: number }>()
  const errors = new Map<string, { start: number; error: ErrorClass | undefined }>()
  const enumExports = new Map<string, { start: number; numeric: boolean }>()
  type Definition = { place: Place; body: Token; settings?: number[] } & (
    | { kind: "record" | "enum" }
    | { kind: "type"; base: string; rule: string }
  )
  // A type in the namespace of the entry has its short name here, and any other its full name.
  const definitions = new Map<string, Definition>()
  const publicTypes = new Map<string, string>()
  const aliases = new Map<string, { name: string; start: number }>()
  // The namespaces whose functions become exports, besides the entry itself.
  const exported = new Map<string, number>()
  const docs = new Map<string, string[]>()
  function describe(path: string, above: Token[] | undefined) {
    const lines = prose(above)
    if (lines.length) docs.set(path, lines)
  }

  const references = () => [...marked.values()].includes("JSReference")
  // Report a mistake where a type is declared.
  const refuse = (id: string, message: string): never => {
    const { place, body } = definitions.get(id)!
    return within(place, () => fail(body.start, message))
  }

  const publicType = (id: string) => aliases.get(id)?.name ?? id.slice(id.lastIndexOf(".") + 1)
  // A capital letter shows a constant or a deliberate spelling.
  const publicMember = (id: string) =>
    camelCase && !/[A-Z]/.test(id)
      ? plainName(id).replace(/(?<=[a-z\d])_+([a-z\d])/g, (_, next: string) => next.toUpperCase())
      : plainName(id)
  // Keep the name from the source only if JavaScript uses another one.
  const label = (id: string, name = id) => ({ name, ...(name !== id && { bloodName: id }) })

  // A block is one token, which ends in front of its closing brace.
  const endOf = (token: Token) => token.end! + (token.text === "{" ? 1 : 0)

  // The source of some tokens on one line. A comment between them becomes a space.
  function lineOf(first: number, end: number) {
    const parts = tokens.slice(first, end).map((token, i) => {
      const gap = i > 0 && endOf(tokens[first + i - 1]!) < token.start
      return (gap ? " " : "") + source.slice(token.start, endOf(token))
    })
    return parts
      .join("")
      .replace(/\s+/g, " ")
      .replace(/(?<=[([]) | (?=[)\]])/g, "")
  }

  // The base and the rule of `type Port = u16 where self >= 1024`. The declaration ends with its
  // line, unless an operator or an open bracket continues it.
  function refinement(index: number) {
    let end = index
    for (let depth = 0; end < tokens.length; end++) {
      const { text, start } = tokens[end]!
      const before = tokens[end - 1]!
      const line = source.slice(endOf(before), start).includes("\n")
      const fresh = line && /^(?!(?:where|else)$)\w/.test(text)
      const continued = /^(?:where|[-+*/%&|^=<>!.])$/.test(before.text)
      if (!depth && (text === ";" || (fresh && !continued))) break
      if (text === "(" || text === "[") depth++
      else if (text === ")" || text === "]") depth--
    }
    const where = tokens.slice(index, end).findIndex(({ text }) => text === "where")
    if (where < 0) return { base: lineOf(index, end), rule: "" }
    return { base: lineOf(index, index + where), rule: lineOf(index + where + 1, end) }
  }

  // A namespace lasts until the next one. The lines above it apply to all of its names, and those
  // in the entry also to what it uses from other files. Returns the lines that export more of them.
  function openNamespace(index: number, convert = false) {
    const exports: { start: number; paths: string[] }[] = []
    camelCase = convert
    for (const line of (tokens[index]!.docs ?? []).filter(directive)) {
      const [setting, ...paths] = directive(line)!
      const { start } = line
      if (setting === "camelCase" && !paths.length) camelCase = true
      else if (setting === "export" && paths.every((path) => /^[A-Za-z_]\w*(?:\.\w+)*$/.test(path)))
        exports.push({ start, paths })
      else
        fail(
          start,
          "Use only `/// @js camelCase` and `/// @js export image.filters` above a namespace.",
        )
      unused.delete(start)
    }
    cursor = index + 1
    namespace = name("namespace")
    while (take(".")) namespace += "." + name("namespace")
    return exports
  }

  function isType(index: number) {
    const [pub, kind, id, body] = tokens.slice(index, index + 4).map(({ text }) => text)
    const fields = (kind === "struct" || kind === "enum") && body === "{"
    return pub === "pub" && !!id && (fields || (kind === "type" && body === "="))
  }

  // The key in `definitions` of a type in the current namespace.
  const idOf = (word: string) => (namespace === home ? word : namespace + "." + word)

  // Read the settings of a type. Its fields wait until something uses the type.
  function declare(index: number) {
    const [{ docs: above = [] }, head, { text: word }, body] = tokens.slice(index) as [
      Token,
      Token,
      Token,
      Token,
    ]
    const { text: kind } = head
    const id = idOf(word)
    if (head.linear) linear.add(id)
    for (const line of above) unused.delete(line.start)
    const lines = above.filter(directive)
    const words = lines.flatMap((line) => directive(line)!)
    const given = (key: string) =>
      words.filter((word) => word.startsWith(key)).map((word) => word.slice(key.length))
    const [alias, ...renames] = given("name=")
    const [tag, ...retags] = given("tag=")
    const [style, ...restyles] = given("case=")
    const chosen = errorClass(words, lines[0]?.start ?? body.start)
    const marker = words
      .filter((word) => !/^(?:name|tag|case)=/.test(word))
      .map((word) => word.replace(/^error=.*/, "error"))
      .join(" ")
    if (alias !== undefined) {
      if (renames.length || !isExportName(alias) || builtinTypes.has(alias))
        fail(lines[0]!.start, "Use `/// @js name=PublicName` once, with a valid TypeScript name.")
      aliases.set(id, { name: alias, start: lines[0]!.start })
    }
    if (tag !== undefined) {
      if (kind !== "enum" || marker || retags.length || !isMemberName(tag))
        fail(
          lines[0]!.start,
          "Use `/// @js tag=type` once, on a public enum with data. Only `name=` and `case=` can stand beside it.",
        )
      tags.set(id, { name: tag, start: body.start })
    }
    if (style !== undefined) {
      if (kind !== "enum" || restyles.length || !Object.hasOwn(spellings, style))
        fail(
          lines[0]!.start,
          "Use `/// @js case=kebab-case` once, on a public enum. Choose from `lowercase`, `UPPERCASE`, `camelCase`, `snake_case`, `SCREAMING_SNAKE_CASE` and `kebab-case`.",
        )
      if (marker === "union" || marker === "enum number")
        fail(
          lines[0]!.start,
          "Remove `case=`. JavaScript never sees the variant names of this enum.",
        )
      cases.set(id, { spell: spellings[style]!, start: lines[0]!.start })
    }
    if (marker === "union" || marker.startsWith("union ")) {
      if (kind !== "enum" || marker !== "union")
        fail(body.start, "Use `@js union` on a public enum with distinct JavaScript types.")
      unions.set(id, body.start)
    } else if (marker === "error" || marker.startsWith("error ")) {
      if (kind !== "enum" || marker !== "error")
        fail(
          body.start,
          "Use `@js error` or `@js error=TypeError` on a public enum that implements Show.",
        )
      errors.set(id, { start: body.start, error: chosen })
    } else if (marker === "enum" || marker.startsWith("enum ")) {
      if (kind !== "enum" || (marker !== "enum" && marker !== "enum number"))
        fail(body.start, "Use `@js enum` or `@js enum number` on a public fieldless enum.")
      if (!isExportName(publicType(id)))
        fail(body.start, `Rename '${id}'. This enum needs a valid JS export name.`)
      enumExports.set(id, { start: body.start, numeric: marker === "enum number" })
    } else if (marker === "transparent" || marker.startsWith("transparent ")) {
      if (kind !== "struct" || marker !== "transparent")
        fail(body.start, "Use `@js transparent` on a public struct with one field.")
      transparent.set(id, body.start)
    } else if (/^(class|portable|external)(?: |$)/.test(marker)) {
      if (
        kind !== "struct" ||
        !["class", "portable", "external", "external portable"].includes(marker)
      )
        fail(
          body.start,
          "Use `@js class`, `@js portable`, `@js external` or `@js external portable` on a public struct.",
        )
      if (id !== word && !exported.has(namespace))
        fail(
          body.start,
          `Put \`/// @js export ${namespace}\` above the namespace of the entry. '${id}' needs the functions of this file as its methods.`,
        )
      classNames.add(id)
      if (marker.startsWith("external")) externals.add(id)
      if (marker.endsWith("portable")) portable.add(id)
    } else if (Object.hasOwn(wrappers, marker)) {
      const [wrapper, field] = wrappers[marker as keyof typeof wrappers]
      if (
        word !== wrapper ||
        kind !== "struct" ||
        source
          .slice(body.start + 1, body.end)
          .replace(/\s/g, "")
          .replace(/,$/, "") !== field.replace(/\s/g, "")
      )
        fail(body.start, `Use \`pub struct ${wrapper} { ${field} }\` with \`@js ${marker}\`.`)
      if (alias !== undefined)
        fail(lines[0]!.start, `Remove \`name=\`. ${wrapper} has a type in JavaScript already.`)
      const clash =
        marker === "reference" && functions.find((fn) => referenceNames.includes(fn.name))
      if (clash)
        fail(
          body.start,
          `Rename '${clash.name}'. The JSReference binding already exports this function.`,
        )
      marked.set(id, wrapper)
    } else if (marker || (lines.length && !words.some((word) => word.includes("=")))) {
      const wrong = `\`${`@js ${marker}`.trim()}\``
      if (kind === "type")
        fail(lines[0]!.start, `Remove ${wrong}. Only \`name=\` can stand above a type with a rule.`)
      fail(
        lines[0]!.start,
        kind === "enum"
          ? `Replace ${wrong} on an enum. Use \`@js union\`, \`@js tag=type\`, \`@js case=kebab-case\`, \`@js enum\`, \`@js enum number\` or \`@js error\`.`
          : `Replace ${wrong} on a struct. Use \`@js class\`, \`@js portable\`, \`@js external\` or \`@js external portable\` for a class, \`@js transparent\` for a struct around one value, or the setting of a wrapper such as \`@js date\`.`,
      )
    }
    if (definitions.has(id)) fail(body.start, `Duplicate type '${id}'.`)
    if (word !== plainName(word))
      fail(body.start, `Rename '${id}'. A public type needs a name that is no keyword in Blood.`)
    describe(id, above)
    const place = here()
    if (kind === "type") definitions.set(id, { place, kind, body, ...refinement(index + 4) })
    else definitions.set(id, { place, kind: kind === "enum" ? "enum" : "record", body })
    const name = publicType(id)
    const other = publicTypes.get(name)
    if (other && marked.has(id))
      fail(
        body.start,
        `Use '${other}' instead of '${id}'. The exports need one type for each wrapper.`,
      )
    if (other) {
      const rename = (id + other).includes(".") ? " with `name=`" : ""
      fail(body.start, `Rename '${id}'${rename}. '${other}' is also '${name}' in JavaScript.`)
    }
    publicTypes.set(name, id)
  }

  // A public function or constant, which takes the lines above it.
  const isBinding = (index: number) =>
    tokens[index]!.text === "pub" && /^(?:fn|const)$/.test(tokens[index + 1]?.text ?? "")

  // Every other line stands inside a type, which reads it once something uses the type.
  function attached(lines: Iterable<number>, bodies: Token[]) {
    for (const start of lines)
      if (!bodies.some((body) => body.start < start && start < body.end!))
        fail(
          start,
          "Nothing uses this `@js` line. Put it directly above a public function, constant, type, or concrete struct or enum.",
        )
  }

  // The first pass over the entry. Functions can use the types below them.
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]!.text === "namespace") {
      if (home) fail(tokens[i + 1]?.start ?? limit, "Use one namespace per entry file.")
      const lines = openNamespace(i)
      home = namespace
      for (const { start, paths } of lines)
        for (const path of paths.length ? paths : [home]) exported.set(path, start)
    } else if (home && isType(i)) declare(i)
    else if (isBinding(i)) for (const line of tokens[i]!.docs ?? []) unused.delete(line.start)
  }
  cursor = 0
  attached(
    unused,
    Array.from(definitions.values(), ({ body }) => body),
  )

  // The declarations in another file of the project, by their full names.
  type Found = { place: Place; index: number; settings: number[] }
  type Catalog = { found: Map<string, Found>; parts: Part[] }
  const entry = here()
  const catalogs = new Map<SourceFile, Catalog>()
  function catalog(file: SourceFile) {
    const known = catalogs.get(file)
    if (known) return known
    const found: Catalog["found"] = new Map()
    const parts: Part[] = []
    const result = { found, parts }
    catalogs.set(file, result)
    within({ ...entry, ...file, unused: new Set() }, () => {
      const comments: Token[] = []
      tokens = scan(source, fail, comments)
      limit = source.length
      const settings = comments.filter(directive).map((line) => line.start)
      const openings = tokens.flatMap(({ text }, i) => (text === "namespace" ? [i] : []))
      tokens.forEach(({ text }, i) => {
        if (text === "namespace") {
          openNamespace(i, entry.camelCase)
          const next = openings[openings.indexOf(i) + 1] ?? tokens.length
          const end = tokens[next]?.start ?? source.length
          const others = tokens[next]?.docs?.map((line) => line.start) ?? []
          const lines = settings.filter(
            (line) => tokens[i]!.start < line && line < end && !others.includes(line),
          )
          parts.push({ ...here(), tokens: tokens.slice(i, next), end, lines })
        } else if (/^(?:fn|const|struct|enum|type)$/.test(text) && tokens[i + 2]?.text !== ".")
          found.set(`${namespace}.${tokens[i + 1]?.text}`, {
            place: here(),
            index: i - 1,
            settings,
          })
      })
    })
    return result
  }
  let library: SourceFile[][] | undefined
  // The package of the entry comes first. Only the files that mention a name need a scan.
  function search<T>(path: string, read: (file: Catalog) => T | T[]): T[] {
    const word = path.slice(path.lastIndexOf(".") + 1)
    library ??= others()
    for (const files of library) {
      const found = files
        .filter((file) => file.source.includes(word))
        .flatMap((file) => read(catalog(file)))
      if (found.length) return found
    }
    return []
  }
  function find(path: string): Found | undefined {
    const found = search(path, (file) => file.found.get(path) ?? [])
    if (found.length > 1) {
      const places = found.map(({ place }) => place.filename).join(" and ")
      error(`'${path}' is declared in ${places}. Keep one of them.`)
    }
    return found[0]
  }

  // The declaration behind the name of a type, in the entry or in another file of the project.
  function lookup(word: string | undefined): string | undefined {
    if (!word || !/^[A-Za-z_]/.test(word) || word.startsWith("std.")) return
    if (isScalar(word) || word === "str") return
    const path = word.includes(".") ? word : namespace + "." + word
    const short = path.startsWith(home + ".") ? path.slice(home.length + 1) : path
    const id = short.includes(".") ? path : short
    if (definitions.has(id)) return id
    // A name in front of type parameters is one of Blood's own, such as `Vec<T>`.
    const found = peek() === "<" ? undefined : find(path)
    if (!found) return
    return within(found.place, () => {
      if (!isType(found.index)) return
      declare(found.index)
      definitions.get(id)!.settings = found.settings
      return id
    })
  }

  function inside<T>(body: Token, parse: () => T): T {
    const offset = body.start + (body.text === "{" ? 1 : 0)
    const outer = tokens,
      position = cursor,
      outerLimit = limit
    limit = body.end ?? source.length
    tokens = scan(source.slice(offset, body.end), (i, m) => fail(i + offset, m))
    for (const t of tokens) {
      t.start += offset
      if (t.end !== undefined) t.end += offset
      for (const line of t.docs ?? []) line.start += offset
    }
    cursor = 0
    const value = parse()
    tokens = outer
    cursor = position
    limit = outerLimit
    return value
  }

  // The source of a default value, which ends at a comma, a line break or the end of the list.
  function defaultValue() {
    const start = tokens[cursor]?.start ?? limit
    let end = start
    for (let depth = 0; cursor < tokens.length; cursor++) {
      const token = tokens[cursor]!
      const { text } = token
      if (!depth) {
        if (text === "," || text === ")") break
        if (end > start && text !== "." && source.slice(end, token.start).includes("\n")) break
      }
      if (text === "(" || text === "[" || text === "<") depth++
      else if (text === ")" || text === "]" || text === ">") depth--
      end = endOf(token)
    }
    return source.slice(start, end)
  }

  // The conditions of a function, as written and on one line. Each ends at the next one or at the
  // body, which is the first block that nothing continues. Only Blood needs those in `ensures`.
  function conditions() {
    const found: { text: string; line: string }[] = []
    while (peek() === "requires" || peek() === "ensures") {
      const wanted = peek() === "requires"
      const first = ++cursor
      for (let depth = 0; cursor < tokens.length; cursor++) {
        const { text } = tokens[cursor]!
        const next = tokens[cursor + 1]?.text ?? ""
        const body = text === "{" && !/^(?:requires|ensures|else|is|as|\W)$/.test(next)
        if (!depth && (body || text === "requires" || text === "ensures")) break
        if (text === "(" || text === "[") depth++
        else if (text === ")" || text === "]") depth--
      }
      const start = tokens[first]?.start ?? limit
      const text = source.slice(start, endOf(tokens[cursor - 1]!))
      if (wanted) found.push({ text, line: lineOf(first, cursor) })
    }
    return found
  }

  // JavaScript can leave out a value that has a default.
  function fallback(id: string, type: BloodType, mutable = false) {
    const start = tokens[cursor]?.start ?? limit
    if (!take("=")) return
    const text = defaultValue()
    const value = visible(type)
    const kind = typeof value === "object" && value.kind
    if (mutable || isOpaque(value) || value === "JSReference" || kind === "callback")
      fail(start, `Remove the default of '${id}'. Only JavaScript can supply this value.`)
    if (kind === "class" && !/^(?:Option)?\.None$/.test(text))
      fail(start, `Use \`.None\` as the default of '${id}'.`)
    return text
  }

  const unmarked = "Put `/// @js error` above the enum to choose the JavaScript class of a variant."

  // The JavaScript class that `error=TypeError` chooses, above an enum of errors or a variant.
  function errorClass(words: string[], start: number) {
    const [given, ...others] = words.filter((word) => word.startsWith("error="))
    const found = errorClasses.find((name) => given === `error=${name}`)
    if (given && (!found || others.length))
      fail(
        start,
        "Use `error=` once, with `Error`, `TypeError`, `RangeError` or `SyntaxError` as the class.",
      )
    return found
  }

  // The names of a field or a variant, from the `@js` line above it. A variant of an error can also
  // choose its JavaScript class there.
  function memberLabel(
    id: string,
    above: Token[] = [],
    initial = publicMember(id),
    unseen = "",
    thrown = false,
  ) {
    const lines = above.filter(directive)
    if (!lines.length) return label(id, initial)
    const { start } = lines[0]!
    if (unseen) fail(start, `Remove this line. JavaScript never sees ${unseen}.`)
    for (const line of lines) unused.delete(line.start)
    const words = lines.flatMap((line) => directive(line)!)
    if (words[0]?.startsWith("value="))
      fail(start, "Put `/// @js enum number` above the enum to choose the number of a variant.")
    const chosen = errorClass(words, start)
    if (chosen && !thrown) fail(start, unmarked)
    const names = words.filter((word) => !word.startsWith("error="))
    if (chosen && !names.length) return { ...label(id, initial), error: chosen }
    const alias = names[0]?.startsWith("name=") ? names[0].slice(5) : ""
    if (names.length !== 1 || !isMemberName(alias))
      fail(
        start,
        `Use \`/// @js name=publicName\` above '${id}', with letters, digits or any of \`_ $ @ # : . / + -\`.`,
      )
    return { ...label(id, alias), ...(chosen && { error: chosen }) }
  }

  // The names and the TypeScript type of a field, from the `@js` lines above it.
  function fieldLabel(id: string, above: Token[] = [], unseen = "") {
    const typed = above.filter((line) => typeLine(line)?.word === "type")
    for (const line of typed) unused.delete(line.start)
    const [declared] = typed.map((line) => typeLine(line)!.text)
    if (typed.length > 1 || (declared !== undefined && !isTypeText(declared)))
      fail(
        typed[0]!.start,
        `Use \`/// @js type "GET" | "POST"\` once above '${id}', with a complete TypeScript type.`,
      )
    const others = above.filter((line) => !typed.includes(line))
    return { ...memberLabel(id, others, undefined, unseen), ...(declared && { declared }) }
  }

  // Each variant counts on from the one above it, as in TypeScript and Rust.
  function variantNumber({ text: id, start, docs: above = [] }: Token, numbers: number[]) {
    const lines = above.filter(directive)
    for (const line of lines) unused.delete(line.start)
    const words = lines.flatMap((line) => directive(line)!).join(" ")
    const given = /^value=(0|-?[1-9]\d*|0x[\da-fA-F]+)$/.exec(words)?.[1]
    const value = given ? Number(given) : (numbers.at(-1) ?? -1) + 1
    const at = lines[0]?.start ?? start
    if ((lines.length && !given) || !Number.isSafeInteger(value))
      fail(
        at,
        `Use \`/// @js value=10\` above '${id}', with a whole number that is safe in JavaScript.`,
      )
    if (numbers.includes(value))
      fail(at, `Choose another number for '${id}'. This enum already has ${value}.`)
    return value
  }

  // The types being read. One that needs itself gets an object for all its uses.
  const visiting = new Map<string, RecursiveType | undefined>()
  type NamedType = RecordType | EnumType | RefinedType | TaggedType | RecursiveType
  const cache = new Map<string, NamedType>()

  // The namespaces that the entry exports from other files.
  const parts = [...exported].flatMap(([path, start]) => {
    const found = search(path, ({ parts }) => parts.filter((part) => part.namespace === path))
    if (!found.length)
      fail(
        start,
        library?.length
          ? `No other file of this project has \`namespace ${path}\`.`
          : "Add a `package.blood` above this file to export from others.",
      )
    return found
  })
  function eachPart(read: (part?: Part) => void) {
    for (const part of parts)
      within(part, () => {
        cursor = 0
        limit = part.end
        read(part)
      })
  }
  eachPart((part) => {
    const lines = new Set(part!.lines)
    const bodies: Token[] = []
    for (; cursor < tokens.length; cursor++) {
      const found = isType(cursor)
      if (!found && !isBinding(cursor)) continue
      const own = (tokens[cursor]!.docs ?? []).filter(directive)
      for (const line of own) lines.delete(line.start)
      if (!found) continue
      bodies.push(tokens[cursor + 3]!)
      // A setting such as `@js enum` counts even if no function uses the type.
      if (own.length) lookup(tokens[cursor + 2]!.text)
    }
    attached(lines, bodies)
  })

  function findClasses() {
    for (; cursor < tokens.length; cursor++) {
      const [pub, fn, word, dot, method] = tokens.slice(cursor, cursor + 5).map(({ text }) => text)
      if (pub !== "pub" || fn !== "fn" || dot !== ".") continue
      const id = lookup(word) ?? word!
      const kind = definitions.get(id)?.kind
      if (method === "new" && kind !== "enum" && kind !== "type" && !transparent.has(id))
        classNames.add(id)
      grouped.add(id)
    }
  }
  findClasses()
  eachPart(findClasses)
  cursor = 0
  for (const id of classNames) grouped.delete(id)
  // Whether the functions in the namespace of this type become exports.
  const isExported = (id: string) =>
    !id.includes(".") || exported.has(definitions.get(id)!.place.namespace)
  function named(id: string, start: number): NamedType
  function named(id: string, start: number, thrown: true): TaggedType
  function named(id: string, start: number, thrown = false): NamedType {
    if (classNames.has(id))
      fail(
        start,
        `'${id}' is a class. Pass an instance as a parameter of its own, alone or in an Option. Only a result can contain instances.`,
      )
    if (linear.has(id)) {
      const own = definitions.get(id)!.kind === "record" && isExported(id)
      const advice = own ? "Put `/// @js class` above this struct" : "Keep the value inside a class"
      fail(start, `${advice}. JavaScript cannot copy the linear type '${id}'.`)
    }
    if (errors.has(id) && !thrown)
      fail(
        start,
        `'${id}' is an error. Use it only in \`Result<T, ${id}>\` or \`fails { ${id} }\`. Use a separate enum for plain data.`,
      )
    const known = cache.get(id)
    if (known) {
      const held = instancesOf(known)[0]
      if (held && !inResult)
        fail(
          start,
          `'${id}' contains an instance of '${nameOf(held, true)}'. Use it only in a result.`,
        )
      return known
    }
    if (visiting.has(id) && transparent.has(id)) {
      // JavaScript has no object for this struct, so the type around this use gets the value itself.
      const open = [...visiting.keys()]
      if (open.slice(open.indexOf(id)).every((other) => transparent.has(other)))
        refuse(
          id,
          `Remove \`@js transparent\` from '${id}'. A struct that contains itself needs an object in JavaScript.`,
        )
      visiting.delete(id)
    } else if (visiting.has(id)) {
      const own = label(id, publicType(id))
      const union = unions.has(id) && { union: true as const }
      const type = visiting.get(id) ?? ({ kind: "recursive", ...own, ...union } as RecursiveType)
      visiting.set(id, type)
      return type
    }
    const { place, body, settings = [] } = definitions.get(id)!
    for (const line of settings) if (body.start < line && line < body.end!) place.unused.add(line)
    return within(place, () => define(id, thrown))
  }

  function define(id: string, thrown: boolean): NamedType {
    const own = label(id, publicType(id))
    const def = definitions.get(id)!
    if (def.kind === "type") {
      const { body, base, rule } = def
      if (!rule)
        return fail(
          body.start,
          `Add a rule to '${id}', as in \`type ${id} = u32 where self > 0\`. Use the plain type for a value without one.`,
        )
      if (!isScalar(base))
        return fail(
          body.start,
          `Use a number or bool as the base of '${id}'. Blood cannot tell whether a value of '${base}' satisfies a rule.`,
        )
      const refined: RefinedType = { kind: "refined", ...own, base, rule }
      cache.set(id, refined)
      return refined
    }
    visiting.set(id, undefined)
    const parsed = inside<Exclude<NamedType, RecursiveType | RefinedType>>(def.body, () => {
      const variants: TaggedType["variants"] = []
      const fields: Parameter[] = []
      const names = new Set<string>()
      const numbers: number[] | undefined = enumExports.get(id)?.numeric ? [] : undefined
      const tag = tags.get(id)?.name
      const preset = errors.get(id)?.error
      const lone = transparent.has(id)
      const unseen = lone
        ? "the field of a transparent struct"
        : unions.has(id)
          ? "the variant names of a union"
          : ""
      const publicVariant = (name: string) => cases.get(id)?.spell(wordsOf(name)) ?? name
      while (peek() !== undefined) {
        const first = tokens[cursor]!
        const above = first.docs
        if (def.kind === "record" && !take("pub"))
          error(
            isExported(id)
              ? `Expose every field of '${id}' with pub, or keep its state in Blood with \`@js class\` above the struct.`
              : `Expose every field of '${id}' with pub. For a class, also put \`/// @js export ${namespace}\` above the namespace of the entry.`,
          )
        const field = name("field")
        const member = numbers
          ? label(field, plainName(field))
          : def.kind === "enum"
            ? memberLabel(field, above, publicVariant(plainName(field)), unseen, thrown)
            : fieldLabel(field, above, unseen)
        numbers?.push(variantNumber(first, numbers))
        if (member.name === "__proto__" || names.has(member.name))
          error(`Invalid or duplicate field '${member.name}' in '${id}'.`)
        names.add(member.name)
        const path = `${id}.${plainName(field)}`
        describe(path, above)
        if (def.kind === "enum") {
          const named = peek() === "{"
          const payload: Parameter[] = []
          if (named) {
            const body = tokens[cursor++]!
            inside(body, () => {
              while (peek() !== undefined) {
                const above = tokens[cursor]!.docs
                const key = name("field")
                const member = fieldLabel(key, above)
                if (member.name === "__proto__" || payload.some((p) => p.name === member.name))
                  error(`Invalid or duplicate field '${member.name}' in '${id}.${field}'.`)
                if (member.name === tag)
                  error(
                    `Rename '${tag}' in '${id}.${field}'. The tag of this enum is the same property.`,
                  )
                describe(`${path}.${plainName(key)}`, above)
                expect(":")
                payload.push({ ...member, type: type("field") })
                // Blood can only leave out a field while it constructs the variant.
                if (take("=")) defaultValue()
                take(",")
              }
              if (!payload.length) fail(body.start, `Remove empty braces from '${id}.${field}'.`)
            })
          } else if (take("(")) {
            if (peek() === ")") error(`Remove empty parentheses from '${id}.${field}'.`)
            if (tag === "value")
              error(
                `Choose another tag for '${id}'. Data in parentheses already uses the property 'value'.`,
              )
            do {
              payload.push({ name: String(payload.length), type: type("field") })
            } while (take(",") && peek() !== ")")
            expect(")")
          }
          variants.push({ ...(preset && { error: preset }), ...member, named, fields: payload })
        } else {
          expect(":")
          const value = type("field")
          const given = fallback(field, value)
          // JavaScript has no object that could leave out the field of a transparent struct.
          fields.push({ ...member, type: value, ...(given && !lone && { fallback: true }) })
        }
        take(",")
      }
      if (!names.size) fail(def.body.start, `Use a nonempty type for '${id}'.`)
      if (lone) {
        const [{ type: content }] = fields as [Parameter]
        if (fields.length > 1)
          fail(
            def.body.start,
            `Use \`@js transparent\` on a struct with one field. '${id}' has ${fields.length}.`,
          )
        if (typeof content === "object" && content.kind === "class")
          fail(
            def.body.start,
            `Return '${nameOf(content, true)}' instead of '${id}'. JavaScript only holds a handle for an instance.`,
          )
      }
      if (unions.has(id)) {
        if (variants.length < 2)
          fail(def.body.start, `Declare at least two variants for union '${id}'.`)
        const union: UnionKind[] = []
        for (const variant of variants) {
          const kind = unionKind(variant)
          if (!kind || union.includes(kind))
            return fail(
              def.body.start,
              `Use a distinct JavaScript type for '${id}.${variant.name}' in this union. Remove \`@js union\` to keep explicit tags.`,
            )
          union.push(kind)
        }
        return { kind: "tagged", ...own, variants, union }
      }
      if (tag) {
        const data = variants.filter((v) => v.fields.length)
        if (!data.length)
          fail(def.body.start, `Remove \`tag=\`. JavaScript uses the names of '${id}' as text.`)
        // Only data in parentheses needs a property of its own.
        const flat = data.every((v) => v.named)
        for (const variant of variants)
          if (variant.named || (flat && !variant.fields.length)) variant.flat = true
        return { kind: "tagged", ...own, tag, variants }
      }
      if (thrown || variants.some((v) => v.fields.length))
        return { kind: "tagged", ...own, variants }
      return def.kind === "enum"
        ? {
            kind: "enum",
            ...own,
            variants: [...names],
            ...(variants.some((variant) => variant.bloodName) && {
              keys: variants.map((variant) => nameOf(variant, true)),
            }),
            ...(numbers && { numbers }),
          }
        : { kind: "record", ...own, fields, ...(lone && { transparent: true }) }
    })
    const recursive = visiting.get(id)
    visiting.delete(id)
    // An enum without data cannot contain itself.
    if (recursive && parsed.kind !== "enum") {
      recursive.definition = parsed
      if (!ends(recursive))
        fail(
          def.body.start,
          `Recursive type '${id}' has no end. Put it in an Option, a collection or one of several variants.`,
        )
      const bytes = arrayBytes(parsed)
      if (bytes > maxNestedBytes)
        fail(
          def.body.start,
          `Use a Vec for the arrays in '${id}'. They can take ${bytes} bytes on the stack for every level of this type, and ${maxNestedBytes} bytes is the limit.`,
        )
    }
    const result = recursive ?? parsed
    cache.set(id, result)
    return result
  }

  // Blood can only build a value if some path through its type does not lead back to the type.
  function ends(type: BloodType, above: BloodType[] = []): boolean {
    if (typeof type === "string") return true
    if (type.kind === "recursive")
      return !above.includes(type) && (!type.definition || ends(type.definition, [...above, type]))
    if (type.kind === "tagged")
      return type.variants.some(({ fields }) => fields.every((f) => ends(f.type, above)))
    return (
      (type.kind !== "record" &&
        type.kind !== "tuple" &&
        type.kind !== "box" &&
        !(type.kind === "list" && type.size)) ||
      partsOf(type).every((part) => ends(part, above))
    )
  }

  // At 32 nested vectors, Blood rejects even the generated decoder call.
  const maxVectorDepth = 31
  const substitutions = new Map<string, BloodType>()
  function listDepth(element: BloodType): number {
    if (typeof element === "object") {
      if (element.kind === "box") return listDepth(element.inner) + 1
      return element.kind === "list" ? element.depth + 1 : 1
    }
    if (wrapperNames.has(element) || isDate(element) || element.startsWith("Option<"))
      return 1 + (element.match(/Vec</g)?.length ?? 0)
    return element.startsWith("Vec<") && isNumeric(element.slice(4, -1)) ? 2 : 0
  }
  function collection(
    name: Collection,
    start: number,
    position: "parameter" | "return" | "field",
    depth: number,
  ): BloodType {
    const tree = name.startsWith("BTree")
    const map = name.endsWith("Map")
    const limit = `Use at most ${maxVectorDepth} nested collections.`
    expect("<")
    if (map) {
      if (!take("str")) error(`Use \`str\` keys in ${tree ? "std." : ""}${name}<str, T>.`)
      expect(",")
    }
    if (depth >= maxVectorDepth) fail(start, limit)
    const element = type(position, depth + 1)
    if (element === "()") fail(start, "Store a value under each key of this map.")
    if (!map && !isSingle(element)) fail(start, "Use a scalar, string or fieldless enum in a set.")
    expect(">")
    const rows = typeof element === "string" ? jsonVector(element)?.depth : undefined
    // A tree keeps its leaves in one more nested type than a hash collection.
    const levels = Math.max(listDepth(element), rows ? rows + 1 : 0, tree ? 2 : 1)
    if (levels > maxVectorDepth) fail(start, limit)
    return { kind: "list", collection: name, element, depth: levels }
  }
  // Blood keeps an array on the stack. A WebAssembly module has one megabyte of it, which has to hold
  // several copies of each argument, and all levels of a type that contains itself.
  const maxArrayBytes = 32 * 1024
  const maxNestedBytes = 512
  // The bytes that a value can take on the stack.
  function bytesOf(type: BloodType, above: BloodType[] = []): number {
    if (type === "bool") return 1
    if (isNumeric(type)) return Number(type.slice(1)) / 8
    if (type === "std.json.Value") return 56
    if (isOpaque(type) || isDate(type) || type === "JSReference") return 8
    // A text or a vector. The type of an option around a number is a string, too.
    if (typeof type === "string") return 24
    const sum = (fields: Parameter[]) =>
      fields.reduce((n, field) => n + Math.max(8, bytesOf(field.type, above)), 0)
    if (type.kind === "option") return 8 + bytesOf(type.inner, above)
    if (type.kind === "list" && type.size)
      return (type.optional ? 8 : 0) + type.size * itemBytes(type.element, above)
    if (type.kind === "list") return type.collection ? 176 : 24
    if (type.kind === "record" || type.kind === "tuple") return sum(type.fields)
    if (type.kind === "tagged") return 8 + Math.max(...type.variants.map((v) => sum(v.fields)))
    // Blood keeps a value of a type that is directly inside the same type elsewhere.
    if (type.kind === "recursive" && type.definition && !above.includes(type))
      return bytesOf(type.definition, [...above, type])
    // The parser does not know the private fields of a class.
    return type.kind === "class" ? 64 : 8
  }
  // The bridge has to write out a call for each item, unless the items are numbers or booleans. So
  // any other item counts as 8 bytes or more, which limits the number of calls.
  function itemBytes(type: BloodType, above?: BloodType[]) {
    return isScalar(type) ? bytesOf(type) : Math.max(8, bytesOf(type, above))
  }
  // The bytes of all arrays in one level of a type that contains itself.
  function arrayBytes(type: BloodType): number {
    if (typeof type === "string" || type.kind === "recursive") return 0
    if (type.kind === "list" && type.size) return bytesOf(type)
    const sum = (parts: BloodType[]) => parts.reduce((n, part) => n + arrayBytes(part), 0)
    if (type.kind !== "tagged") return sum(partsOf(type))
    return Math.max(...type.variants.map((v) => sum(v.fields.map((field) => field.type))))
  }
  // Blood only accepts a written-out number.
  function arrayLength(element: BloodType, start: number) {
    const text = tokens[cursor]?.text ?? ""
    const digits = /^(0x[\da-f_]+|0o[0-7_]+|0b[01_]+|\d[\d_]*)(?:[iu]\d+)?$/i.exec(text)?.[1]
    if (!digits) return error("Write the length of this array as a number, as in `[u8; 32]`.")
    cursor++
    const size = Number(digits.replaceAll("_", ""))
    if (!size) fail(start, "Give this array at least one item.")
    if (element === "()") fail(start, "Store a value in each item of this array.")
    const bytes = size * itemBytes(element)
    if (bytes > maxArrayBytes)
      fail(
        start,
        `Use a Vec here. This array can take ${Math.ceil(bytes / 1024)} KB on the stack, and ${maxArrayBytes / 1024} KB is the limit.`,
      )
    return size
  }
  function classType(name: string): ClassType {
    return {
      kind: "class",
      ...label(name, publicType(name)),
      ...(externals.has(name) && { external: true }),
      ...(portable.has(name) && { portable: true }),
    }
  }
  // The next name of a type. `std.Vec` always means Blood's own type, but `Vec` can be one of the file.
  function typeName() {
    let id = peek()
    cursor++
    while (id && /^\w/.test(id) && take(".")) id += "." + (tokens[cursor++]?.text ?? "")
    return id
  }
  // The file can also declare a type with this name.
  function takeResult() {
    const save = cursor
    const word = typeName()
    if ((word === "Result" || word === "std.Result") && take("<")) return true
    cursor = save
    return false
  }
  // JavaScript only sees the text of an unmarked error, so Blood can check the type on its own. It can
  // come from a package outside the project, such as `std.json.Bad`, or from the prelude.
  function errorType() {
    const word = typeName()
    const id = lookup(word)
    if (id || !word) return id
    return /^(?:Malformed|NotFound)$/.test(word)
      ? "std." + word
      : word.includes(".")
        ? word
        : undefined
  }
  // Read only the names, because JavaScript never sees the fields of an unmarked error.
  function errorParts(id: string): ErrorPart[] | undefined {
    const def = definitions.get(id)
    if (!def) return Object.hasOwn(libraryErrors, id) ? libraryErrors[id] : undefined
    const fields = (open: boolean) => {
      const names: string[] = []
      for (; peek() !== undefined; take(",")) {
        // Blood only builds a struct with a private field where it is declared.
        if (!open && !take("pub")) return
        names.push(name("field"))
        expect(":")
        defaultValue()
      }
      return { fields: names, named: true }
    }
    return within(def.place, () =>
      inside(def.body, () => {
        if (def.kind !== "enum") {
          const part = fields(false)
          return part && [part]
        }
        const parts: ErrorPart[] = []
        for (; peek() !== undefined; take(",")) {
          const variant = name("field")
          if (peek() === "{") {
            parts.push({ variant, ...inside(tokens[cursor++]!, () => fields(true)!) })
            continue
          }
          const items: string[] = []
          if (take("(")) {
            do {
              defaultValue()
              items.push(String(items.length))
            } while (take(",") && peek() !== ")")
            expect(")")
          }
          if (take("=")) defaultValue()
          parts.push({ variant, fields: items, named: false })
        }
        return parts
      }),
    )
  }
  // Blood can give an instance away with any result, but it only borrows each argument.
  let inResult = false
  // Only a whole parameter or result comes with the inputs of its function.
  function type(
    position: "parameter" | "return" | "field",
    depth = 0,
    inputs?: Parameter[],
  ): BloodType {
    const start = tokens[cursor]?.start ?? limit
    const word = typeName()
    if (position !== "field" && word && substitutions.has(word)) return substitutions.get(word)!
    if (isScalar(word) || word === "str") return word
    const id = lookup(word)
    if (id) {
      const wrapper = marked.get(id)
      if (wrapper === "FilePath" && (position === "field" || depth))
        fail(
          start,
          "Use FilePath as a function parameter or return type. Use str for a nested path.",
        )
      if (wrapper) return wrapper as BloodType
      return (inputs || inResult) && classNames.has(id) ? classType(id) : named(id, start)
    }
    switch (word) {
      case "Map":
      case "Set":
      case "std.Map":
      case "std.Set":
      case "std.BTreeMap":
      case "std.BTreeSet":
        return collection(word.replace("std.", "") as Collection, start, position, depth)
      case "std.json.Value":
      case "std.time.Timestamp":
        return word
      case "Option":
      case "std.Option": {
        expect("<")
        const hint =
          "Use Option<T> with a scalar, string, Date, owned vector, array, map, set, record, tuple, tagged enum or fieldless enum."
        // A slice, which has no length behind its element.
        if (peek() === "[" && tokens[cursor + 2]?.text === "]") fail(start, hint)
        const given = type(position, depth, inputs)
        const inner = visible(given)
        if (typeof inner === "object" && "union" in inner && inner.union)
          fail(start, "Remove Option from this untagged union. Use an empty variant for null.")
        if (
          isOptional(inner) ||
          inner === "()" ||
          inner === "std.json.Value" ||
          (inner !== "JSDate" && wrapperNames.has(inner))
        )
          fail(start, hint)
        expect(">")
        if (typeof given === "string") return `Option<${given}>` as BloodType
        if (given.kind === "list" || given.kind === "class") return { ...given, optional: true }
        return { kind: "option", inner: given }
      }
      case "Box":
      case "std.Box": {
        expect("<")
        const inner = type(position, depth + 1)
        if (inner === "()") fail(start, "Put a value into this Box.")
        if (typeof inner === "object" && inner.kind === "class")
          fail(
            start,
            `Return '${nameOf(inner, true)}' without its Box. JavaScript only holds a handle for an instance.`,
          )
        expect(">")
        return { kind: "box", inner }
      }
      case "[":
      case "Vec":
      case "std.Vec": {
        const vector = word !== "["
        if (vector) expect("<")
        const limit = `Use at most ${maxVectorDepth} vector dimensions.`
        if (depth >= maxVectorDepth) fail(start, limit)
        const element = type(position, depth + 1)
        const size = vector || !take(";") ? undefined : arrayLength(element, start)
        const text =
          typeof element === "string" && (vector || size) && jsonVector(`Vec<${element}>`)
        const levels = Math.max(
          text ? text.depth : 0,
          vector || size ? listDepth(element) : 0,
          size ? 1 : 0,
        )
        if (levels > maxVectorDepth) fail(start, limit)
        if (size) {
          expect("]")
          return { kind: "list", element, depth: levels, size }
        }
        if (!levels && !isNumeric(element))
          return fail(
            start,
            "Use a numeric element type in a slice. Vectors also accept text, booleans, JSON, typed values, tuples, enums, records and nested vectors.",
          )
        expect(vector ? ">" : "]")
        if (text) return text.type as BloodType
        if (levels) return { kind: "list", element, depth: levels }
        if (vector) return `Vec<${element}>` as BloodType
        if (
          depth > 0 ||
          (position !== "parameter" && !inputs?.some((p) => p.type === `[${element}]`))
        )
          fail(
            start,
            `Use Vec<${element}> for owned data. A borrowed [${element}] result needs a matching input slice.`,
          )
        return `[${element}]` as BloodType
      }
      case "(": {
        if (take(")")) {
          if (position !== "return" && !(position === "parameter" && peek() === "->"))
            fail(start, "Remove the unit () parameter.")
          return "()"
        }
        const fields: Parameter[] = []
        do {
          const move = take("move")
          const field = { name: String(fields.length), type: type(position, depth) }
          fields.push({ ...field, ...(move && { move }) })
        } while (take(",") && peek() !== ")")
        expect(")")
        if (position !== "parameter" || peek() !== "->") {
          if (fields.some((field) => field.move))
            fail(start, "Remove `move` from this tuple. Put it in front of the whole parameter.")
          if (fields.length < 2) fail(start, "A tuple needs at least two fields.")
        }
        return { kind: "tuple", fields }
      }
      default:
        return fail(
          start,
          word && /^(?!std\.).+\./.test(word)
            ? `Cannot find a public type '${word}'. Declare it in a package of this workspace.`
            : `Unsupported ${position} type '${word ?? ""}'. Expose a supported value or a public record.`,
        )
    }
  }

  function bound() {
    take("?")
    name("namespace")
    while (take(".")) name("namespace")
    if (take("<")) {
      do bound()
      while (take(","))
      expect(">")
    }
  }

  function specialization(spec: Token | undefined, member: Member | undefined) {
    substitutions.clear()
    if (!take("<")) {
      if (spec) fail(spec.start, "Remove `types=` from a non-generic declaration.")
      return
    }
    if (member) error("Expose a generic method through a public free function.")
    if (!spec)
      return error("Give this generic function a concrete binding with `/// @js types=i32`.")
    const names: string[] = []
    do {
      const id = name("parameter")
      if (names.includes(id)) error(`Duplicate type parameter '${id}'. Rename it.`)
      names.push(id)
      if (take(":")) {
        do bound()
        while (take("+"))
      }
    } while (take(",") && peek() !== ">")
    expect(">")
    return inside(spec, () => {
      const args: string[] = []
      do {
        const start = cursor
        const concrete = type("field")
        const id = names[args.length]
        if (id) substitutions.set(id, concrete)
        args.push(
          tokens
            .slice(start, cursor)
            .map(({ text }, i, all) =>
              // A name after a dot has its namespace already.
              definitions.has(idOf(text)) && all[i - 1]?.text !== "."
                ? namespace + "." + text
                : text,
            )
            .join(""),
        )
      } while (take(","))
      if (peek() !== undefined || args.length !== names.length)
        fail(
          spec.start,
          `Give \`types=\` ${names.length} concrete types for <${names.join(", ")}>.`,
        )
      return args
    })
  }

  // The linear class inside a value that Blood can only give up as a whole.
  function trapped(type: BloodType, seen = new Set<BloodType>()): string | undefined {
    if (typeof type === "string" || seen.has(type)) return
    seen.add(type)
    const whole =
      type.kind === "recursive" || (type.kind === "list" && !!(type.collection || type.size))
    const names = whole ? instancesOf(type).map((part) => nameOf(part, true)) : []
    return (
      names.find((id) => linear.has(id)) ??
      partsOf(type)
        .map((part) => trapped(part, seen))
        .find(Boolean)
    )
  }

  const setters = new Map<string, { place: Place; start: number }>()
  function readBindings() {
    const opening = tokens.findIndex(({ text }) => text === "namespace")
    while (cursor < tokens.length) {
      const kind = isBinding(cursor) ? tokens[cursor + 1]!.text : undefined
      if (!kind) {
        cursor++
        continue
      }
      const { start, docs: above = [] } = tokens[cursor]!
      const { docs, bindings } = annotation(above, start, fail)
      const keys = bindings.flatMap((settings) => Object.keys(settings))
      if (kind === "const") {
        // A public constant can be meant for other Blood modules, so only a marked one is exported.
        if (!keys.length) {
          cursor += 2
          continue
        }
        if (!keys.includes("constant") || keys.some((key) => key !== "constant" && key !== "alias"))
          fail(start, "Use `/// @js const name=publicName` above this constant.")
      } else if (keys.includes("constant"))
        fail(start, "Put `@js const` above a `pub const` declaration.")
      if (opening < 0 || cursor < opening) error("Declare a namespace before the first export.")
      cursor += 2
      const declaration = cursor
      const before = functions.length
      for (const settings of bindings) {
        cursor = declaration
        parseBinding(docs, settings, before)
      }
    }
  }
  readBindings()
  eachPart(readBindings)

  // JavaScript reads a constant once, so only an immutable value can stand for it.
  function constantType(): BloodType {
    expect(":")
    const start = tokens[cursor]?.start ?? limit
    const word = typeName() ?? ""
    const id = lookup(word)
    const plain = id && definitions.get(id)!.kind === "record" && !transparent.has(id)
    const value = id && !plain ? named(id, start) : (word as BloodType)
    if (!isSingle(value))
      return fail(start, "Use a scalar, string or fieldless enum for an exported constant.")
    expect("=")
    return value
  }

  function parseBinding(docs: string[], settings: Settings, before: number) {
    const { constant, access, iterator, chain, dispose, types } = settings
    const { async, awaited, queue, tasks } = settings
    const { externalBuffer, eager, template, returns: resultText, inputs } = settings
    const start = tokens[cursor]?.start ?? source.length
    const owner = name("function")
    const elsewhere = namespace !== home && { namespace }
    // The bridge calls these functions where the private names of this file mean the same.
    const addHelper = (text: string) =>
      helpers.push({ text, ...(filename !== entry.filename && { filename, namespace }) })
    const misplaced = () =>
      fail(
        start,
        "Use `@js iterator` on a class method that takes only its receiver and returns Option<T>. JavaScript always calls it `next`.",
      )
    if (iterator && (settings.alias || access)) misplaced()
    const closing = () =>
      fail(
        start,
        "Use `/// @js dispose` alone, once in a class, such as above `pub fn Log.close(move log: Log)`. The function can fail, but it takes nothing else, returns nothing and has no `requires`.",
      )
    if (dispose && Object.keys(settings).length > 1) closing()
    const alias = iterator ? "next" : dispose ? "dispose" : settings.alias
    if (tasks && !async)
      fail(start, "Use `@js async tasks` on a function that needs `std.tasks.Tasks`.")
    let id = owner
    // The name of its type in `definitions`.
    let ownerId = owner
    let member: Member | undefined
    let publicName = alias ?? publicMember(owner)
    if (constant && peek() === ".") error(`Use a plain name for the constant in '${owner}'.`)
    if (take(".")) {
      const found = lookup(owner)
      if (found && marked.has(found))
        fail(start, "Keep binding wrappers separate from exported classes.")
      if (!found)
        return fail(
          start,
          `Declare '${owner}' as a public type without type parameters before exporting its functions.`,
        )
      ownerId = found
      const prop = name("method")
      const key = alias ?? publicMember(prop)
      const holder = publicType(ownerId)
      if (classNames.has(ownerId)) {
        if (prop === "new" && iterator) misplaced()
        if (prop === "new" && alias) fail(start, "Remove the alias from this constructor.")
        const external = externals.has(ownerId)
        if (external && access)
          fail(
            start,
            "Use a method for an external value. Remove the property accessor annotation.",
          )
        if (external && iterator)
          fail(
            start,
            "An external value cannot be iterable. Remove `@js external` from its struct.",
          )
        const fixed = ["prototype", "constructor", "dispose", "caller"]
        if ((fixed.includes(key) && !dispose) || (key === "new" && prop !== "new"))
          error(
            key === "dispose"
              ? "Put `/// @js dispose` above this function, or rename it. Every class has a `dispose` method."
              : `Rename the reserved class member '${key}'.`,
          )
        member = {
          owner: holder,
          name: key,
          kind: prop === "new" ? "new" : "static",
          ...(external && { external }),
          ...(portable.has(ownerId) && { portable: true }),
          ...(access && { access }),
          ...(iterator && { iterator }),
          ...(chain && { chain }),
          ...(dispose && { dispose }),
        }
      } else if (!isExportName(holder))
        fail(
          start,
          `Rename '${owner}'. The object with its functions needs a valid JS export name.`,
        )
      id += "." + prop
      publicName = holder + "." + key
    }
    if (alias && (reservedExports.has(alias) || (id === owner && reserved.has(alias))))
      fail(start, `Rename '${alias}'. This name is reserved in JavaScript modules.`)
    const taken = publicTypes.get(publicName) ?? ""
    if (classNames.has(taken))
      fail(start, `Rename '${publicName}'. A class already uses this export.`)
    if (grouped.has(taken))
      fail(start, `Rename '${publicName}'. The functions of '${taken}' already use this export.`)
    const exported = publicName.split(".")[0]!
    if (references() && referenceNames.includes(exported))
      fail(start, `Rename '${exported}'. The JSReference binding already exports this function.`)
    if (dispose && functions.some((fn) => fn.name === publicName)) closing()
    const twin = functions.find(
      (fn, i) =>
        (i < before && nameOf(fn, true) === id && (fn.namespace ?? home) === namespace) ||
        (fn.name === publicName && !(access && fn.member?.access && fn.member.access !== access)),
    )
    if (twin) {
      const hint = (twin.namespace ?? home) === namespace ? "" : " with `/// @js name=`"
      fail(start, `Duplicate export '${publicName}'. Rename one of them${hint}.`)
    }
    if (constant) {
      functions.push({
        ...label(id, publicName),
        ...elsewhere,
        ...(docs.length && { docs }),
        constant,
        params: [],
        result: constantType(),
      })
      return
    }
    const begin = tokens[cursor]?.start ?? limit
    const typeArgs = specialization(types, member)
    const generics = source.slice(begin, tokens[cursor]?.start ?? limit)
    expect("(")
    const params: Parameter[] = []
    // The declarations of the values that a condition can read.
    const readable: string[] = []
    if (member?.kind === "static") {
      const save = cursor
      const move = take("move")
      const mutable = take("mut")
      cursor++
      if (!(move && mutable) && take(":") && lookup(typeName()) === ownerId) {
        member.kind = "method"
        member.mutable = mutable
        if (move) member.move = true
        const { start } = tokens[save + Number(move || mutable)]!
        readable.push(source.slice(start, tokens[cursor - 1]!.end))
        if (peek() !== ")") expect(",")
      } else cursor = save
    }
    if ((member?.kind === "static" || member?.external) && ["name", "length"].includes(member.name))
      error(`Rename the reserved static member '${member.name}'.`)
    while (!take(")")) {
      const move = take("move")
      const mutable = take("mut")
      if (move && mutable) error("Use `move` or `mut` on a parameter, never both.")
      const paramStart = tokens[cursor]?.start ?? source.length
      const word = plainName(name("parameter"))
      const param = publicMember(word)
      const declared = inputs?.get(word)?.text
      if (params.some((p) => p.name === param))
        fail(paramStart, `Duplicate parameter '${param}'. Rename it.`)
      expect(":")
      const typeStart = tokens[cursor]?.start ?? limit
      // Parentheses list the arguments of a callback. A tuple is one argument.
      const listed = peek() === "("
      let input = type("parameter", 0, params)
      if (take("->")) {
        if (tasks)
          fail(paramStart, "Remove the JS callback from this task export. Pass input data instead.")
        const list =
          listed && typeof input === "object" && input.kind === "tuple" ? input.fields : undefined
        const args = input === "()" ? [] : (list?.map((f) => f.type) ?? [input])
        const moves = list?.flatMap((f, i) => (f.move ? [i] : [])) ?? []
        const caught = takeResult()
        const result = type("return")
        if (caught) {
          expect(",")
          if (type("return") !== "str")
            error("Use `str` as the error of this Result. It gets the message of the exception.")
          expect(">")
        }
        const fails = take("fails")
        if (fails && !take("E"))
          error("Write `fails E` behind this callback. Blood has no other name for its failures.")
        if (fails && caught)
          fail(paramStart, "Remove `fails E`. This Result already gets what the callback throws.")
        for (const t of [...args, result]) {
          if (typeof t === "object" && t.kind === "class")
            fail(
              paramStart,
              `Use a record instead of '${nameOf(t, true)}' in this callback. An instance cannot cross it.`,
            )
          if (t === "FilePath") fail(paramStart, "Use str for a path in a callback.")
        }
        input = {
          kind: "callback",
          params: args,
          ...(moves.length && { moves }),
          ...(fails && { fails }),
          ...(caught && { caught }),
          result,
          ...(awaited && { awaited }),
          ...(queue && result === "()" && !caught && { queued: true }),
        }
      }
      const kept: ClassType | undefined =
        move && typeof input === "object" && input.kind === "class" ? { ...input, move } : undefined
      const instance =
        typeof input === "object" && input.kind === "class" && !input.optional ? input : undefined
      if (mutable && !instance && !(typeof input === "string" && input.startsWith("[")))
        fail(
          paramStart,
          "Use mut only on a class instance or a numeric slice such as mut bytes: [u8].",
        )
      const element = move && sliceElement(input)
      if (element)
        fail(
          paramStart,
          `Use \`move ${word}: Vec<${element}>\`. Blood only borrows a [${element}].`,
        )
      if (move && typeof input === "object" && input.kind === "callback")
        fail(paramStart, "Remove `move`. Blood can only borrow a callback.")
      const typeText = source.slice(typeStart, tokens[cursor - 1]!.end)
      if (typeof input !== "object" || input.kind !== "callback")
        readable.push(source.slice(paramStart, tokens[cursor - 1]!.end))
      const missing = fallback(param, input, mutable)
      // A missing instance has no handle, which already means `.None`.
      if (missing && !(typeof input === "object" && input.kind === "class"))
        addHelper(
          `pub fn blood_js_default_${functions.length}_${params.length}${generics}() -> ${typeText} {\n${missing}\n}`,
        )
      params.push({
        name: param,
        type: kept ?? (instance && mutable ? { ...instance, mutable } : input),
        ...(move && { move }),
        ...(mutable && !instance && { mutable }),
        ...(missing && { fallback: true }),
        ...(declared && { declared }),
      })
      inputs?.delete(word)
      if (!take(",")) {
        expect(")")
        break
      }
    }
    if (params.some((p) => p.mutable)) {
      if (member || async || awaited || tasks)
        fail(start, "Use mutable slices only on synchronous free functions.")
      if (
        !params.every((param) => {
          const type = visible(param.type)
          return typeof type === "string"
            ? isScalar(type) || type.startsWith("[")
            : type.kind === "refined" ||
                (type.kind === "list" && type.size && isNumeric(type.element) && !type.optional)
        })
      )
        fail(start, "Use only scalar and slice arguments alongside a mutable slice.")
    }
    const calls = params.flatMap(({ type }) =>
      typeof type === "object" && type.kind === "callback" ? [type] : [],
    )
    if (awaited && !calls.length)
      fail(start, "Use `@js await` only on a function with callback parameters.")
    if (queue && !((async || awaited) && calls.some((call) => call.queued)))
      fail(
        start,
        "Use `@js async queue` or `@js await queue` on a function with a callback that returns nothing, such as `progress: u32 -> ()`. Blood waits for any other answer.",
      )
    const returns = take("->")
    const resultType = returns && takeResult()
    let result: BloodType
    if (member?.kind === "new") {
      const at = cursor
      if (!returns || lookup(typeName()) !== ownerId) {
        cursor = at
        error(`Return ${owner} or Result<${owner}, str> from its constructor.`)
      }
      result = classType(ownerId)
    } else {
      inResult = true
      result = returns ? type("return", 0, params) : "()"
      inResult = false
    }
    if (access && instancesOf(result).length)
      fail(start, "Return a new instance from a method instead of a property.")
    const stuck = trapped(result)
    if (stuck)
      fail(
        start,
        `Return '${stuck}' in a Vec instead. Blood cannot take a linear value out of a map, an array with a fixed length or a type that contains itself.`,
      )
    if (member?.move && (access || iterator || chain))
      fail(start, "Remove `move` from the receiver. JavaScript still needs it after this call.")
    if ((async || awaited) && requiresOwnerThread({ member, params, result }))
      fail(
        start,
        "Keep constructors and properties synchronous. Mark each class that a worker uses or returns with `@js portable`.",
      )
    let failure: BloodFunction["error"]
    const failures: string[] = []
    if (resultType) {
      expect(",")
      const save = cursor
      const fault = errorType()
      if (fault) failures.push(fault)
      else {
        cursor = save
        if (type("return") !== "str")
          error("Use `str` or a public type with Show as the error of this Result.")
      }
      expect(">")
      failure = fault ? "typed" : "result"
    }
    const needs: Service[] = []
    if (take("needs")) {
      const row = tokens[cursor]
      expect("{")
      inside(row!, () => {
        while (peek() !== undefined) {
          const at = tokens[cursor]!.start
          const service = typeName() ?? ""
          if (!Object.hasOwn(services, service))
            fail(
              at,
              `The bridge cannot provide '${service}'. Use ${Object.keys(services).join(", ")}, or provide your own services inside '${id}'.`,
            )
          needs.push(service as Service)
          if (peek() !== undefined) expect(",")
        }
      })
    }
    if (needs.includes("std.tasks.Tasks") !== !!tasks)
      fail(start, "Use `@js async tasks` together with `needs { std.tasks.Tasks }`.")
    // In a clause, `E` stands for everything that the callbacks throw.
    const forwarded = forwards({ params })
    if (take("fails") && !(forwarded && take("E"))) {
      const row = tokens[cursor]
      if (row?.text !== "{")
        error(
          "Put the error types of this function in braces. Only `fails E` of a callback has none.",
        )
      expect("{")
      inside(row!, () => {
        while (peek() !== undefined) {
          const at = tokens[cursor]!.start
          if (forwarded && take("E")) {
            if (peek() !== undefined) expect(",")
            continue
          }
          if (failure) fail(at, "Use either a fails clause or a Result, not both.")
          const fault = errorType()
          if (!fault || failures.includes(fault))
            return fail(at, "Use public error types with Show in `fails`, each of them once.")
          failures.push(fault)
          if (peek() !== undefined) expect(",")
        }
        if (!failures.length && !forwarded) error("Name a public error type with Show in `fails`.")
      })
    }
    failure ??= failures.length || forwarded ? "fails" : undefined
    const thrown = failures.map((name): ErrorType => {
      const parts = failures.length > 1 && errorParts(name)
      return {
        name,
        ...(errors.has(name) && { fault: named(name, start, true) }),
        ...(parts && { parts }),
      }
    })
    const [first, second] = failures.length > 1 ? thrown.filter(({ parts }) => !parts) : []
    if (first && second)
      fail(
        start,
        `Convert '${first.name}' or '${second.name}' in '${id}'. Blood can catch only one error whose fields the bridge cannot use.`,
      )
    const required = conditions()
    if (required.length) {
      const checks = required.map(({ text }, i) => `if (${text}) { } else { return ${i + 1}u32 }\n`)
      addHelper(
        `pub fn blood_js_requires_${functions.length}${generics}(${readable.join(", ")}) -> u32 {\n${checks.join("")}0u32\n}`,
      )
    }
    if (!take("{"))
      error(
        `Expected a body for '${id}'. Remove '${peek() ?? ""}' or wrap it in a plain public function.`,
      )
    if (dispose && !(member?.move && !params.length && result === "()" && !required.length))
      closing()
    if (access) {
      if (member?.kind !== "method") fail(start, "Use get or set on an instance method.")
      if (access === "get" && (params.length || result === "()"))
        fail(start, "A getter must take only the receiver and return a value.")
      if (access === "set") {
        if (!member?.mutable || params.length !== 1 || params[0]!.fallback || result !== "()")
          fail(start, "A setter needs a mutable receiver and one value and must return unit.")
        setters.set(publicName, { place: here(), start })
      }
    }
    if (iterator && (member?.kind !== "method" || params.length || !isOptional(result))) misplaced()
    if (chain && (member?.kind !== "method" || member.external || access || result !== "()"))
      fail(
        start,
        "Use `@js this` on a class method that returns nothing. JavaScript gets its instance.",
      )
    for (const [word, { start }] of inputs ?? [])
      fail(start, `'${id}' has no parameter '${word}'. Use a name from the Blood declaration.`)
    if (template && (member?.kind === "new" || access || iterator))
      fail(
        start,
        "Remove `@js template`. TypeScript allows no type parameters on a constructor, a property or an iterator.",
      )
    if (resultText && (member?.kind === "new" || access === "set" || chain))
      fail(
        start,
        "Remove `@js returns`. A constructor, a setter and a method with `@js this` have a fixed result.",
      )
    const externalElement = externalBuffer
      ? (vectorElement(result) ?? sliceElement(result))
      : undefined
    if (eager && (!externalBuffer || member || !sliceElement(result)))
      fail(
        start,
        "Use `@js external eager` on a free function returning an input-backed numeric slice.",
      )
    if (externalBuffer && (member || !externalElement))
      fail(
        start,
        "Use `@js external` on a free function returning a numeric vector or input-backed slice, such as `Vec<u8>` or `[f64]`.",
      )
    functions.push({
      ...label(id, publicName),
      ...elsewhere,
      ...(externalElement && { externalElement }),
      ...(eager && { eager }),
      ...(docs.length && { docs }),
      ...(typeArgs && { typeArgs }),
      ...((async || awaited) && { async: true }),
      ...(needs.length && { needs }),
      ...(required.length && { requires: required.map(({ line }) => line) }),
      params,
      result,
      ...(failure && { error: failure }),
      ...(thrown.length && { errors: thrown }),
      ...(member && { member }),
      ...(template && { template }),
      ...(resultText && { declared: resultText }),
    })
  }
  for (const [key, { place, start }] of setters) {
    const getter = functions.find((fn) => fn.name === key && fn.member?.access === "get")
    const setter = functions.find((fn) => fn.name === key && fn.member?.access === "set")!
    if (!getter || !isDeepStrictEqual(getter.result, setter.params[0]!.type))
      within(place, () =>
        fail(start, `Define a getter for '${key}' with the same type as its setter.`),
      )
  }
  const made = new Set<string>()
  for (const { member, result } of functions) {
    for (const { name } of instancesOf(result)) made.add(name)
    if (!member?.iterator) continue
    const clash = functions.find(
      (fn) =>
        fn.member?.owner === member.owner &&
        fn.member.kind === "method" &&
        iteratorNames.includes(fn.member.name),
    )
    if (clash)
      refuse(
        publicTypes.get(member.owner)!,
        `Rename '${clash.name}' with \`name=\`. JavaScript iterators already have this method.`,
      )
  }
  for (const id of classNames) {
    if (!made.has(publicType(id)))
      refuse(
        id,
        `Nothing creates '${id}'. Return ${id} from a public function or add a public ${id}.new constructor.`,
      )
    if (
      linear.has(id) &&
      !functions.some(({ member }) => member?.dispose && publicTypes.get(member.owner) === id)
    )
      refuse(
        id,
        `Put \`/// @js dispose\` above the function that ends a '${id}', such as \`pub fn ${id}.close(move value: ${id})\`. Blood never drops a linear value on its own.`,
      )
  }
  inResult = true
  for (const [id, start] of [...unions, ...transparent]) named(id, start)
  for (const [id, { start }] of tags) named(id, start)
  inResult = false
  for (const [id, { start }] of errors) named(id, start, true)
  const enums: EnumType[] = []
  for (const [id, { start }] of enumExports) {
    const name = publicType(id)
    if (
      functions.some((fn) => (fn.member?.owner ?? fn.name) === name) ||
      (references() && referenceNames.includes(name))
    )
      refuse(id, `Rename '${name}'. Another binding already uses this enum export.`)
    const value = named(id, start)
    if (value.kind !== "enum")
      return refuse(id, "Remove the `@js enum` marker from an enum with data.")
    const clash = enumKeys(value).find((key) =>
      functions.some((fn) => fn.name === `${name}.${key}`),
    )
    if (clash)
      refuse(
        id,
        `Rename the function '${name}.${clash}'. The object of this enum has a variant with the same name.`,
      )
    enums.push(value)
  }
  // An object with functions only uses the name of its type.
  const renamed = Array.from(aliases).filter(([id]) => !grouped.has(id))
  // Another entry can use the names of a type in another file.
  for (const [id, { start }] of [...renamed, ...cases])
    if (!cache.has(id) && !classNames.has(id) && definitions.get(id)!.place.unused === unused)
      unused.add(start)
  for (const place of [here(), ...Array.from(definitions.values(), (def) => def.place)])
    within(place, () => {
      for (const start of unused)
        fail(
          start,
          /^.* error=/.test(source.slice(start))
            ? unmarked
            : "Nothing uses this `@js` line. It can only rename a type, field or variant that an exported function or constant uses.",
        )
    })
  if (!functions.length) fail(0, "Add at least one 'pub fn' to the entry file.")
  const wrapperPaths = [...marked]
    .filter(([id, name]) => id !== name)
    .map(([id, name]) => [name, id])
  const places = [...parts, ...Array.from(definitions.values(), (def) => def.place)]
  const files = new Set(places.map((place) => place.filename))
  files.delete(filename)
  return {
    namespace,
    functions,
    ...(helpers.length && { helpers }),
    ...(classNames.size && { classes: [...classNames].map(classType) }),
    ...(enums.length && { enums }),
    ...(docs.size && { docs }),
    ...(references() && { references: true }),
    ...(wrapperPaths.length && { wrappers: Object.fromEntries(wrapperPaths) }),
    ...(files.size && { files: [...files] }),
  }
}
