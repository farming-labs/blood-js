import {
  isScalar,
  type BloodFunction,
  type BloodModule,
  type BloodType,
  type Parameter,
} from "./types.js"

type Token = { text: string; start: number }
type Fail = (start: number, message: string) => never

const reserved = new Set(
  (
    "arguments await break case catch class const continue debugger default delete do else enum eval " +
    "export extends false finally for function if implements import in instanceof interface let new " +
    "null package private protected public return static super switch this throw true try typeof var " +
    "void while with yield"
  ).split(" "),
)

// Only the declaration tokens cross into binding generation. The compiler checks the bodies.
function scan(source: string, fail: Fail): Token[] {
  const tokens: Token[] = []
  const token = /\s+|\/\/[^\r\n]*|\/\*|r(#*)"|[bc]"|"""|[A-Za-z_]\w*|->|./sy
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
      if (/^\s/.test(text) || text.startsWith("//")) continue
      if (text === "/*") fail(start, "Use // for Blood comments.")
      if (text === "}") {
        if (braces.pop() !== undefined) continue
        if (interpolation !== undefined) return
        fail(start, "Unexpected } at the top level.")
      }
      if (!braces.length && interpolation === undefined) tokens.push({ text, start })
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
    }
    const unclosed = braces.pop() ?? interpolation
    if (unclosed !== undefined) fail(unclosed, "Unclosed block. Add the missing }.")
  }

  scanCode()
  return tokens
}

export function parseModule(source: string, filename = "entry.blood"): BloodModule {
  const fail: Fail = (start, message) => {
    const prefix = source.slice(0, start)
    const line = prefix.split("\n").length
    const column = start - prefix.lastIndexOf("\n")
    throw new SyntaxError(`${filename}:${line}:${column}: ${message}`)
  }
  const tokens = scan(source, fail)
  const functions: BloodFunction[] = []
  let namespace = ""
  let cursor = 0
  const peek = () => tokens[cursor]?.text
  const error = (message: string) => fail(tokens[cursor]?.start ?? source.length, message)

  function take(text: string) {
    if (peek() !== text) return false
    cursor++
    return true
  }

  function expect(text: string) {
    if (!take(text)) error(`Expected '${text}'. Found ${peek() ?? "end of file"}.`)
  }

  function name(kind: "namespace" | "function" | "parameter") {
    const id = peek() ?? ""
    if (!/^[A-Za-z_]\w*$/.test(id) || id === "_") {
      error(`Expected a ${kind} name. Use a plain identifier.`)
    }
    if (
      (kind !== "namespace" && reserved.has(id)) ||
      (kind === "function" && ["then", "__proto__", "__esModule"].includes(id))
    ) {
      error(`Rename '${id}'. This name is reserved in JavaScript modules.`)
    }
    cursor++
    return id
  }

  function type(position: "parameter" | "return"): BloodType {
    const start = tokens[cursor]?.start ?? source.length
    const word = peek()
    cursor++
    if (isScalar(word)) return word
    switch (word) {
      case "str":
        return word
      case "Option": {
        expect("<")
        const inner = peek()
        if (!isScalar(inner)) {
          return fail(start, "Use Option<T> with a supported integer, float or bool.")
        }
        cursor++
        expect(">")
        return `Option<${inner}>`
      }
      case "[":
        expect("u8")
        expect("]")
        if (position === "return") fail(start, "Return Vec<u8> instead of a borrowed [u8].")
        return "[u8]"
      case "Vec":
        expect("<")
        expect("u8")
        expect(">")
        if (position === "parameter") fail(start, "Accept [u8] instead of Vec<u8> as input.")
        return "Vec<u8>"
      case "(":
        expect(")")
        if (position === "parameter") fail(start, "Remove the unit () parameter.")
        return "()"
      default:
        return fail(
          start,
          `Unsupported ${position} type '${word ?? ""}'. Expose a plain function using scalars, strings or bytes.`,
        )
    }
  }

  while (cursor < tokens.length) {
    if (take("namespace")) {
      if (namespace) error("Use one namespace per entry file.")
      namespace = name("namespace")
      while (take(".")) namespace += "." + name("namespace")
      continue
    }
    if (peek() !== "pub" || tokens[cursor + 1]?.text !== "fn") {
      cursor++
      continue
    }
    if (!namespace) error("Declare a namespace before the first public function.")
    cursor += 2
    const start = tokens[cursor]?.start ?? source.length
    const id = name("function")
    if (functions.some((fn) => fn.name === id))
      fail(start, `Duplicate export '${id}'. Rename one function.`)
    if (peek() === ".") error("Export a free function instead of a method.")
    if (peek() === "<") error("Wrap the generic function in a concrete public function.")
    expect("(")
    const params: Parameter[] = []
    while (!take(")")) {
      if (peek() === "move" || peek() === "mut")
        error(`Remove the ${peek()} modifier from the parameter.`)
      const paramStart = tokens[cursor]?.start ?? source.length
      const param = name("parameter")
      if (params.some((p) => p.name === param))
        fail(paramStart, `Duplicate parameter '${param}'. Rename it.`)
      expect(":")
      params.push({ name: param, type: type("parameter") })
      if (!take(",")) {
        expect(")")
        break
      }
    }
    const result = take("->") ? type("return") : "()"
    if (!take("{"))
      error(
        `Expected a body for '${id}'. Remove '${peek() ?? ""}' or wrap it in a plain public function.`,
      )
    functions.push({ name: id, params, result })
  }
  if (!functions.length) fail(0, "Add at least one 'pub fn' to the entry file.")
  return { namespace, functions }
}
