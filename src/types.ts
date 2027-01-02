export const numeric = {
  i8: ["int8_t", "Int8Array", "napi_int8_array"],
  u8: ["uint8_t", "Uint8Array", "napi_uint8_array"],
  i16: ["int16_t", "Int16Array", "napi_int16_array"],
  u16: ["uint16_t", "Uint16Array", "napi_uint16_array"],
  i32: ["int32_t", "Int32Array", "napi_int32_array"],
  u32: ["uint32_t", "Uint32Array", "napi_uint32_array"],
  i64: ["int64_t", "BigInt64Array", "napi_bigint64_array"],
  u64: ["uint64_t", "BigUint64Array", "napi_biguint64_array"],
  f32: ["float", "Float32Array", "napi_float32_array"],
  f64: ["double", "Float64Array", "napi_float64_array"],
} as const
export type Numeric = keyof typeof numeric
export type ScalarType = Numeric | "bool"
export type Slice = `[${Numeric}]`
type JsonElement = "str" | "bool" | "std.json.Value"
type JsonVector = `Vec<${JsonElement}>` | `Vec<Vec<${string}>>`
export type Vector = `Vec<${Numeric}>` | JsonVector

export function jsonVector(type: string) {
  let element = type
  let depth = 0
  while (element.startsWith("Vec<") && element.endsWith(">")) {
    depth++
    element = element.slice(4, -1)
  }
  if (element !== "std.json.Value" && !(depth && (element === "str" || element === "bool"))) return
  return { type, element: element as JsonElement, depth }
}
export type PlainType = ScalarType | "str" | Slice | Vector | "()"
type OptionType = `Option<${Exclude<PlainType, "()">}>`
export type AtomicType = PlainType | OptionType
export const opaqueTypes = {
  JSValue: "unknown",
  JSSymbol: "symbol",
  JSBigInt: "bigint",
  JSObject: "object",
  JSGlobal: "typeof globalThis",
  JSNull: "null",
  JSUndefined: "undefined",
} as const
export type OpaqueType = keyof typeof opaqueTypes
// A type that contains itself has no greatest depth, but the stack of a thread has an end.
// Each object and array around a value is one level. The adapter and the browser runtime repeat
// this number.
export const maxLevels = 512

export function isOpaque(type: unknown): type is OpaqueType {
  return typeof type === "string" && Object.hasOwn(opaqueTypes, type)
}
type ByteView = "ArrayBuffer" | "DataView" | "Uint8ClampedArray"
// Blood's own timestamp counts nanoseconds, and `JSDate` milliseconds.
type DateType = "JSDate" | "std.time.Timestamp"
export function isDate(type: unknown): type is DateType {
  return type === "JSDate" || type === "std.time.Timestamp"
}
export type BloodType =
  | ByteView
  | AtomicType
  | OpaqueType
  | DateType
  | `Option<${DateType}>`
  | "JSReference"
  | "std.json.Value"
  | "Latin1String"
  | "UTF16String"
  | "FilePath"
  | RecordType
  | ListType
  | EnumType
  | RefinedType
  | TaggedType
  | TupleType
  | ClassType
  | RecursiveType
  | { kind: "option"; inner: BloodType }
  // A `Box<T>` holds its value in memory of its own. JavaScript only sees the value.
  | { kind: "box"; inner: BloodType }
  | CallbackType

export interface CallbackType {
  awaited?: boolean
  // Blood goes on without an answer.
  queued?: boolean
  kind: "callback"
  params: BloodType[]
  // The positions of the values that Blood gives away.
  moves?: number[]
  // What JavaScript throws is a failure in Blood, which passes it on.
  fails?: true
  // What JavaScript throws is the `Err` of a `Result` in Blood, which gets the message.
  caught?: true
  result: BloodType
}

// A type, a field or a variant can have another name in JavaScript.
interface Named {
  name: string
  bloodName?: string
}

export interface RecordType extends Named {
  kind: "record"
  fields: Parameter[]
  // JavaScript sees the value of the only field instead of an object.
  transparent?: true
}
// Maps have `str` keys. Hash collections keep insertion order and trees sort.
export type Collection = "Map" | "Set" | "BTreeMap" | "BTreeSet"
export interface ListType {
  kind: "list"
  element: BloodType
  depth: number
  optional?: boolean
  collection?: Collection
  // The length of an array such as `[f64; 3]`, which Blood keeps on the stack.
  size?: number
}
export interface EnumType extends Named {
  kind: "enum"
  variants: string[]
  // The names in Blood. An exported enum uses them as its properties.
  keys?: string[]
  // The values in JavaScript, if the enum uses numbers instead of names.
  numbers?: number[]
}
// A number or boolean with a rule, such as `u16 where self >= 1024`.
export interface RefinedType extends Named {
  kind: "refined"
  base: ScalarType
  rule: string
}
export type UnionKind =
  | "null"
  | "undefined"
  | "boolean"
  | "number"
  | "bigint"
  | "string"
  | "symbol"
  | "object"

export const errorClasses = ["Error", "TypeError", "RangeError", "SyntaxError"] as const
export type ErrorClass = (typeof errorClasses)[number]
export interface TaggedType extends Named {
  kind: "tagged"
  union?: UnionKind[]
  // The property that names the variant, if the source chooses one. A flat variant has its fields
  // beside this property instead of in `value`.
  tag?: string
  // The JavaScript class of a failure is `Error` unless the source chooses another one.
  variants: (Named & { named: boolean; fields: Parameter[]; flat?: true; error?: ErrorClass })[]
}
export interface TupleType {
  kind: "tuple"
  fields: Parameter[]
}
// A type that contains itself. Every use of it points to the same definition, which the parser
// adds once it has read all of it.
export interface RecursiveType extends Named {
  kind: "recursive"
  union?: true
  definition: RecordType | TaggedType
}
export interface ClassType extends Named {
  kind: "class"
  optional?: boolean
  external?: boolean
  portable?: boolean
  mutable?: boolean
  // Blood keeps the state, so the call disposes of the instance.
  move?: boolean
}

export function isNumeric(type: unknown): type is Numeric {
  return typeof type === "string" && Object.hasOwn(numeric, type)
}

export function isScalar(type: unknown): type is ScalarType {
  return type === "bool" || isNumeric(type)
}

export interface Parameter extends Named {
  type: BloodType
  move?: boolean
  mutable?: boolean
  // Blood has a default for this value.
  fallback?: true
  // The TypeScript type from the source, which the declarations show instead of their own.
  declared?: string
}

export interface Member {
  owner: string
  name: string
  kind: "new" | "method" | "static"
  mutable?: boolean
  move?: boolean
  external?: boolean
  portable?: boolean
  access?: "get" | "set"
  iterator?: boolean
  // JavaScript gets the instance back, so that it can chain calls.
  chain?: boolean
  // Ends an instance, for `dispose()` and for the garbage collector.
  dispose?: boolean
}

export function requiresOwnerThread({
  member,
  params,
  result,
}: {
  member?: Member | undefined
  params: Parameter[]
  result: BloodType
}) {
  if (member?.kind === "new" || member?.access || member?.dispose) return true
  if (member?.kind === "method" && !member.portable) return true
  return [result, ...params.map((p) => p.type)].some((type) =>
    instancesOf(type).some((part) => !part.portable),
  )
}

// The types directly inside a value.
export function partsOf(type: BloodType): BloodType[] {
  if (typeof type === "string") return []
  if (type.kind === "enum" || type.kind === "refined" || type.kind === "class") return []
  if (type.kind === "callback") return [...type.params, type.result]
  if (type.kind === "option" || type.kind === "box") return [type.inner]
  if (type.kind === "list") return [type.element]
  if (type.kind === "recursive") return type.definition ? [type.definition] : []
  const fields = type.kind === "tagged" ? type.variants.flatMap((v) => v.fields) : type.fields
  return fields.map((field) => field.type)
}

// The classes of all instances inside a value.
export function instancesOf(type: BloodType): ClassType[] {
  const seen = new Set<BloodType>()
  function visit(part: BloodType): ClassType[] {
    if (typeof part === "string" || part.kind === "callback" || seen.has(part)) return []
    if (part.kind === "class") return [part]
    if (part.kind === "recursive") seen.add(part)
    return partsOf(part).flatMap(visit)
  }
  return visit(type)
}

function classNames(type: BloodType, blood: boolean) {
  return [...new Set(instancesOf(type).map((part) => nameOf(part, blood)))]
}

// The services that a function can name in `needs`, each with its layer and the capability which a
// package needs to provide it. Only an exported function can provide them, so an author cannot.
export const services = {
  "std.sys.Clock": { layer: "std.sys.Clock.Live", cap: "Clock" },
  "std.sys.Dns": { layer: "std.sys.Dns.Live", cap: "Net" },
  "std.sys.Env": { layer: "std.sys.SystemEnv", cap: "Env" },
  "std.sys.Fs": { layer: "std.sys.SystemFs", cap: "Fs" },
  "std.sys.Net": { layer: "std.sys.Net.Live", cap: "Net" },
  "std.sys.Poll": { layer: "std.sys.Poll.Live", cap: undefined },
  "std.sys.Process": { layer: "std.sys.SystemProcess", cap: "Process" },
  "std.sys.Random": { layer: "std.sys.Random.Live", cap: "Random" },
  "std.sys.Stdio": { layer: "std.sys.SystemStdio", cap: "Stdio" },
  "std.sys.TlsRoots": { layer: "std.sys.TlsRoots.Live", cap: "Fs" },
  "std.sys.Tty": { layer: "std.sys.Tty.Live", cap: "Tty" },
  "std.sys.Unix": { layer: "std.sys.Unix.Live", cap: "Net" },
  "std.tasks.Tasks": { layer: "std.tasks.PoolTasks", cap: "Scheduler" },
} as const
export type Service = keyof typeof services

// The errors of the system, with the properties that Node gives its own.
export const systemErrors = {
  "std.sys.IoError": ["code", "path"],
  "std.sys.DnsError": ["code", "hostname"],
  "std.os.Errno": ["code"],
} as const
export type SystemError = keyof typeof systemErrors
export function isSystemError(name: string): name is SystemError {
  return Object.hasOwn(systemErrors, name)
}

// A struct, or one variant of an enum. The bridge tells several errors apart by these names, and the
// parser cannot read the ones of Blood's library.
export type ErrorPart = { variant?: string; fields: string[]; named: boolean }
const part = (...fields: string[]): ErrorPart => ({ fields, named: true })
export const libraryErrors: Record<string, ErrorPart[]> = {
  "std.DivByZero": [part()],
  "std.Malformed": [part("at")],
  "std.NotFound": [part()],
  "std.Overflow": [part()],
  "std.io.TooLong": [part("max")],
  "std.json.Bad": [part("at", "field", "expected", "found")],
  "std.os.Errno": [part("code")],
  "std.sys.DnsError": [
    ...["InvalidHost", "NotFound", "TemporaryFailure", "ServerFailure", "OutOfMemory"].map(
      (variant) => ({ variant, ...part("host") }),
    ),
    { variant: "Platform", ...part("host", "code") },
  ],
  "std.sys.IoError": [part("kind", "path")],
  "std.sys.Nonzero": [part("output")],
  "std.tasks.Cancelled": [part()],
}

// A type that a function can fail with.
export interface ErrorType {
  name: string
  // An enum with `@js error`, which names its variant in the `code` of the thrown error.
  fault?: TaggedType
  // Missing if the bridge does not know all fields or cannot use them.
  parts?: ErrorPart[]
}

export interface BloodFunction {
  name: string
  bloodName?: string
  // Missing for a function in the namespace of the entry.
  namespace?: string
  typeArgs?: string[]
  externalElement?: Numeric
  eager?: boolean
  docs?: string[]
  constant?: boolean
  async?: boolean
  needs?: Service[]
  // The conditions that have to hold before a call, each on one line.
  requires?: string[]
  params: Parameter[]
  result: BloodType
  // `Result<T, str>`, a `Result` with another error type, or a `fails` clause.
  error?: "result" | "typed" | "fails"
  errors?: ErrorType[]
  member?: Member
  // TypeScript from the source: type parameters and the type of the result.
  template?: string
  declared?: string
}

// A function that the bridge calls. It joins the file of the function that needs it, because only
// that namespace can use its private names, and the names in a default mean the same there.
export interface Helper {
  text: string
  // Missing for the entry.
  filename?: string
  namespace?: string
}

export interface BloodModule {
  namespace: string
  functions: BloodFunction[]
  helpers?: Helper[]
  classes?: ClassType[]
  enums?: EnumType[]
  // Documentation of types and their members, such as `Layout`, `Layout.width` or `Event.Batch.label`.
  docs?: Map<string, string[]>
  // The full names of wrappers outside the namespace, such as `app.model.JSDate`.
  wrappers?: Record<string, string>
  // The other sources that declare these functions or their types.
  files?: string[]
  references?: boolean
}

// What Blood has around a value: a `Box`, or a transparent struct with one field. Only the bridge has
// to know these layers, from the outside to the inside.
export type Layer = "Box" | { name: string; field: string }
type Layered = { layers?: Layer[] }
export type Leaf = Layered & {
  kind: "leaf"
  type: ScalarType | "str" | "array" | "()"
  element?: Numeric
  owned?: boolean
  size?: number
  optional: boolean
  // The layers inside the `Option` of an optional value.
  inner?: Layer[]
  opaque?: OpaqueType
  // Milliseconds since 1970. Blood's own timestamp has a smaller range, because it counts nanoseconds.
  date?: true | "ns"
  reference?: boolean
  encoding?: "latin1" | "utf16" | "path"
  view?: ByteView
  json?: NonNullable<ReturnType<typeof jsonVector>>
  list?: Shape
  collection?: Collection
  // A type that contains itself, and the key of its layout in one direction.
  recursive?: { name: string; layout: string }
  // The classes of the instances inside an encoding, which cross in a table of their own.
  owning?: string[]
  instance?: ClassType
  enumeration?: EnumType
  // A type with a rule. If JavaScript supplies the value, this also says what an error expects.
  refined?: { name: string; expected?: string }
  callback?: {
    awaited?: boolean
    queued?: boolean
    symbol: string
    params: Leaf[]
    moves?: number[]
    fails?: true
    caught?: true
    result: Leaf
  }
  // A value in the encoding of a list element, which fits in one argument.
  encoded?: Shape
}
export type Shape =
  | Leaf
  | (Layered & {
      kind: "tagged"
      name: string
      union?: UnionKind[]
      option?: true
      tag?: string
      variants: {
        name: string
        payload: Shape | null
        grouped: boolean
        flat?: true
        error?: ErrorClass
      }[]
    })
  | (Layered & {
      kind: "record" | "tuple"
      name?: string
      fields: { name: string; value: Shape; fallback?: true }[]
    })
export interface Binding {
  name: string
  bloodName?: string
  namespace?: string
  typeArgs?: string[]
  externalElement?: Numeric
  eager?: boolean
  constant?: boolean
  // Only for the bridge.
  needs?: Service[]
  errors?: ErrorType[]
  // What the caller reads if a condition does not hold.
  requires?: string[]
  params: {
    name: string
    value: Shape
    move?: boolean
    mutable?: boolean
    fallback?: true
  }[]
  result: Shape
  error?: BloodFunction["error"]
  // What each type of error adds to the message. An enum supplies the `code` and the `value`, and a
  // record lists the properties. Missing if the only type adds nothing. The last one can be what a
  // callback has thrown.
  faults?: (Shape | "thrown" | null)[]
  member?: Member
  // The classes whose instances a call uses or creates. Their stores are its first arguments.
  stores?: string[]
}

// Blood writes `r#` in front of a name that is one of its keywords.
export function plainName(name: string) {
  return name.replace(/^r#/, "")
}

export function enumKeys({ keys, variants }: EnumType) {
  return (keys ?? variants).map(plainName)
}

// The name on one side of the bridge.
export function nameOf({ name, bloodName }: Named, blood: boolean) {
  return (blood && bloodName) || name
}

// A name for the linker. The length in front of a public type tells it from the words around it.
function symbolOf(type: BloodType): string {
  if (type === "()") return "void"
  if (type === "[u8]" || type === "Vec<u8>") return "bytes"
  if (typeof type === "string") return type.replace("[", "slice_").match(/\w+/g)!.join("_")
  switch (type.kind) {
    case "option":
      return "Option_" + symbolOf(type.inner)
    case "box":
      return "Box_" + symbolOf(type.inner)
    case "list":
      return [
        ...(type.optional ? ["Option"] : []),
        type.size ? "array" + type.size : (type.collection ?? "Vec"),
        symbolOf(type.element),
      ].join("_")
    case "tuple":
      return [`tuple${type.fields.length}`, ...type.fields.map((f) => symbolOf(f.type))].join("_")
    case "callback":
      return ["invoke", ...type.params.map(symbolOf), "to", symbolOf(type.result)].join("_")
    default:
      return type.name.length + type.name
  }
}

// Scalars, text and numeric slices cross a callback as they are. Encode a value with more parts.
function callbackValue(type: BloodType, reply: boolean, blood: boolean): Leaf {
  const value = shape(type, reply, blood)
  const plain =
    value.kind === "leaf" &&
    !shape(type, reply, true).layers?.includes("Box") &&
    !(value.optional || value.list || value.recursive) &&
    !(value.json || value.encoding || value.view) &&
    !(reply && value.element && (value.size || value.element !== "u8"))
  return plain ? value : { kind: "leaf", type: "str", optional: false, encoded: value }
}

// The value inside the `Option` of an optional one.
export function present({ inner, ...value }: Leaf): Leaf {
  return { ...value, optional: false, ...(inner && { layers: inner }) }
}

// The outermost layer, and the value inside it.
export function peel({ layers, ...value }: Shape): { layer: Layer; content: Shape } | undefined {
  const [layer, ...rest] = layers ?? []
  return layer && { layer, content: rest.length ? { ...value, layers: rest } : value }
}

// A short rule tells the caller what to pass.
function expected({ name, rule }: RefinedType) {
  return `a valid ${name}` + (rule.length <= 120 ? ` (\`${rule}\`)` : "")
}

function layered(layer: Layer, type: BloodType, argument: boolean, blood: boolean): Shape {
  const value = shape(type, argument, blood)
  return blood ? { ...value, layers: [layer, ...(value.layers ?? [])] } : value
}

// An argument can leave out fields with a default. Blood always returns every field.
export function shape(type: BloodType, argument = false, blood = false): Shape {
  if (typeof type === "object") {
    if (type.kind === "box") return layered("Box", type.inner, argument, blood)
    if (type.kind === "record" && type.transparent) {
      const [field] = type.fields as [Parameter]
      const layer = { name: nameOf(type, true), field: nameOf(field, true) }
      return layered(layer, field.type, argument, blood)
    }
    if (type.kind === "option") {
      const payload = shape(type.inner, argument, blood)
      const { enumeration, recursive } = payload.kind === "leaf" ? payload : {}
      if (payload.kind === "leaf" && !enumeration && !recursive) {
        const { layers, ...value } = payload
        return { ...value, optional: true, ...(layers && { inner: layers }) }
      }
      const kind = enumeration ? (enumeration.numbers ? "number" : "string") : "object"
      return {
        kind: "tagged",
        name: "Option",
        option: true,
        union: ["null", kind],
        variants: [
          { name: "None", payload: null, grouped: false },
          { name: "Some", payload, grouped: false },
        ],
      }
    }
    if (type.kind === "list" || type.kind === "recursive") {
      const owning = classNames(type, blood)
      const own = owning.length && { owning }
      if (type.kind === "list") {
        const { element, size, collection } = type
        const kind = { kind: "leaf", ...(size && { size }), optional: !!type.optional } as const
        // The numbers of an array are in a typed array, like those of a vector.
        if (size && isNumeric(element)) return { ...kind, type: "array", element, owned: true }
        return {
          ...kind,
          type: "str",
          list: shape(element, argument, blood),
          ...(collection && { collection }),
          ...own,
        }
      }
      const recursive = { name: nameOf(type, blood), layout: layoutOf(type, argument) }
      return { kind: "leaf", type: "str", optional: false, recursive, ...own }
    }
    if (type.kind === "callback")
      return {
        kind: "leaf",
        type: "u64",
        optional: false,
        callback: {
          ...(type.awaited && { awaited: true }),
          ...(type.queued && { queued: true }),
          ...(blood && type.moves && { moves: type.moves }),
          ...(blood && type.fails && { fails: type.fails }),
          ...(type.caught && { caught: type.caught }),
          symbol: symbolOf(type),
          params: type.params.map((p) => callbackValue(p, false, blood)),
          result: callbackValue(type.result, true, blood),
        },
      }
    if (type.kind === "tagged") {
      return {
        kind: "tagged",
        name: nameOf(type, blood),
        ...(type.union && { union: type.union }),
        ...(type.tag && { tag: type.tag }),
        variants: type.variants.map(({ named, fields, flat, error, ...variant }) => {
          const grouped = named || fields.length > 1
          const payload: Shape | null = grouped
            ? {
                kind: named ? "record" : "tuple",
                fields: fields.map((field) => ({
                  name: nameOf(field, blood),
                  value: shape(field.type, argument, blood),
                })),
              }
            : fields.length
              ? shape(fields[0]!.type, argument, blood)
              : null
          const name = nameOf(variant, blood)
          return { name, payload, grouped, ...(flat && { flat }), ...(error && { error }) }
        }),
      }
    }
    if (type.kind === "enum") {
      const variants = (blood && type.keys) || type.variants
      const enumeration = { ...type, name: nameOf(type, blood), variants }
      return { kind: "leaf", type: "u32", optional: false, enumeration }
    }
    if (type.kind === "refined") {
      const refined = { name: nameOf(type, blood), ...(argument && { expected: expected(type) }) }
      return { kind: "leaf", type: type.base, optional: false, refined }
    }
    // Zero is never a valid handle, so it also stands for a missing instance.
    if (type.kind === "class") {
      const instance = { ...type, name: nameOf(type, blood) }
      return { kind: "leaf", type: "u64", optional: false, instance }
    }
    const fields = type.fields.map((field) => ({
      name: nameOf(field, blood),
      value: shape(field.type, argument, blood),
      ...(argument && field.fallback && { fallback: true as const }),
    }))
    return {
      kind: type.kind,
      ...(type.kind === "record" && { name: nameOf(type, blood) }),
      // The bridge builds the record from its required fields before it sets the others.
      fields: [...fields.filter((f) => !f.fallback), ...fields.filter((f) => f.fallback)],
    }
  }
  if (type === "JSReference") return { kind: "leaf", type: "u64", optional: false, reference: true }
  if (isOpaque(type)) return { kind: "leaf", type: "u64", optional: false, opaque: type }
  if (type === "FilePath") return { kind: "leaf", type: "str", optional: false, encoding: "path" }
  if (type === "ArrayBuffer" || type === "DataView" || type === "Uint8ClampedArray")
    return { kind: "leaf", type: "array", element: "u8", view: type, owned: true, optional: false }
  if (type === "Latin1String" || type === "UTF16String")
    return {
      kind: "leaf",
      type: "array",
      owned: true,
      element: type === "Latin1String" ? "u8" : "u16",
      encoding: type === "Latin1String" ? "latin1" : "utf16",
      optional: false,
    }
  const optional = type.startsWith("Option<")
  const plain = optional ? type.slice(7, -1) : type
  if (isDate(plain))
    return { kind: "leaf", type: "i64", optional, date: plain === "JSDate" || "ns" }
  const json = jsonVector(plain)
  if (json) return { kind: "leaf", type: "str", optional, json }
  if (plain === "()" || plain === "str" || isScalar(plain))
    return { kind: "leaf", type: plain, optional }
  const element = plain.slice(plain.startsWith("[") ? 1 : 4, -1) as Numeric
  return { kind: "leaf", type: "array", element, optional, owned: plain.startsWith("Vec") }
}

// Both sides of the bridge use the public name, which is an identifier and belongs to one type.
function layoutOf(type: RecursiveType, argument: boolean) {
  return (argument ? "in_" : "out_") + type.name
}

// Visit the type of every value. JavaScript supplies the arguments and the results of callbacks.
function visitTypes(mod: BloodModule, visit: (type: BloodType, argument: boolean) => void) {
  const seen = { in: new Set<BloodType>(), out: new Set<BloodType>() }
  function walk(type: BloodType, argument: boolean) {
    if (typeof type === "object" && type.kind === "callback") {
      for (const param of type.params) walk(param, false)
      return walk(type.result, true)
    }
    if (typeof type === "object" && type.kind === "recursive") {
      const known = argument ? seen.in : seen.out
      if (known.has(type)) return
      known.add(type)
    }
    visit(type, argument)
    for (const part of partsOf(type)) walk(part, argument)
  }
  for (const { params, result, errors = [] } of mod.functions) {
    for (const { type } of params) walk(type, true)
    for (const type of [result, ...errors.flatMap(({ fault }) => fault ?? [])]) walk(type, false)
  }
}

// The layouts of the types that contain themselves. Shapes only refer to them, so they stay finite.
export function layouts(mod: BloodModule, blood = false): Record<string, Shape> {
  const found: Record<string, Shape> = {}
  visitTypes(mod, (type, argument) => {
    if (typeof type === "object" && type.kind === "recursive")
      found[layoutOf(type, argument)] = shape(type.definition, argument, blood)
  })
  return found
}

// The types whose rules the host has to check before a call.
export function rules(mod: BloodModule): RefinedType[] {
  const found = new Map<string, RefinedType>()
  visitTypes(mod, (type, argument) => {
    if (argument && typeof type === "object" && type.kind === "refined") found.set(type.name, type)
  })
  return [...found.values()]
}

// What the package has to declare in `caps`, and the function and service behind each entry.
export function capabilities(mod: BloodModule) {
  return mod.functions.flatMap(({ name, needs = [] }) =>
    needs.flatMap((service) => {
      const { cap } = services[service]
      return cap ? [{ cap, service, name }] : []
    }),
  )
}

// The type of a method or of another function that belongs to a type.
export function ownerOf(fn: BloodFunction | Binding, blood: boolean) {
  const [owner] = nameOf(fn, blood).split(".") as [string]
  return blood && fn.namespace ? `${fn.namespace}.${owner}` : owner
}

function storesOf(fn: BloodFunction, blood: boolean) {
  const types = [...fn.params.map((p) => p.type), fn.result]
  const names = types.flatMap((type) => classNames(type, blood))
  if (fn.member?.kind === "method") names.unshift(ownerOf(fn, blood))
  return [...new Set(names)]
}

function faultShape({ name, fault }: ErrorType, blood: boolean): Shape | null {
  if (fault) return shape(fault, false, blood)
  if (!isSystemError(name)) return null
  const value: Shape = { kind: "leaf", type: "str", optional: false }
  return { kind: "record", fields: systemErrors[name].map((name) => ({ name, value })) }
}

// How JavaScript uses an export.
function usage({ name, member }: BloodFunction) {
  if (member?.access) return (member.access === "get" ? "Read " : "Set ") + name
  if (member?.kind !== "new") return `Call ${name}()`
  return `Call ${member.external ? "" : "new "}${member.owner}()`
}

// The bridge calls Blood, so it needs the names that the source uses.
export function binding(fn: BloodFunction, blood = false): Binding {
  const stores = storesOf(fn, blood)
  const faults: NonNullable<Binding["faults"]> =
    fn.errors?.map((error) => faultShape(error, blood)) ?? []
  if (forwards(fn)) {
    if (fn.error === "result") faults.push(null)
    faults.push("thrown")
  }
  return {
    name: fn.name,
    ...(fn.member && { member: fn.member }),
    ...(fn.error && { error: fn.error }),
    ...((faults.length > 1 || faults[0]) && { faults }),
    ...(blood && fn.errors && { errors: fn.errors }),
    ...(fn.bloodName && { bloodName: fn.bloodName }),
    ...(blood && fn.namespace && { namespace: fn.namespace }),
    ...(fn.typeArgs && { typeArgs: fn.typeArgs }),
    ...(fn.constant && { constant: true }),
    ...(blood && fn.needs && { needs: fn.needs }),
    ...(fn.requires && {
      requires: fn.requires.map((condition) => `${usage(fn)} only when \`${condition}\`.`),
    }),
    ...(fn.externalElement && { externalElement: fn.externalElement }),
    ...(fn.eager && { eager: true }),
    ...(stores.length > 0 && { stores }),
    params: fn.params.map(({ name, type, move, mutable, fallback }) => ({
      name,
      value: shape(type, true, blood),
      ...(move && { move }),
      ...(mutable && { mutable }),
      ...(fallback && { fallback }),
    })),
    result: shape(fn.result, false, blood),
  }
}

// A callback with `fails E` can throw. The function then fails with the same exception.
export function forwards({ params }: Pick<BloodFunction, "params">) {
  return params.some(
    ({ type }) => typeof type === "object" && type.kind === "callback" && type.fails,
  )
}

// Blood has to move an instance out of the value that contains it.
export function owning(value: Shape): boolean {
  if (value.kind === "leaf") return !!(value.owning || value.instance)
  if (value.kind === "tagged") return value.variants.some((v) => v.payload && owning(v.payload))
  return value.fields.some((field) => owning(field.value))
}

export function direct(value: Shape): value is Leaf & { type: ScalarType } {
  return value.kind === "leaf" && !value.optional && isScalar(value.type)
}

export function scalarCType(type: ScalarType) {
  return type === "bool" ? "bool" : numeric[type][0]
}

// Methods that an iterable instance inherits from Iterator.prototype.
export const iteratorNames =
  "map filter take drop flatMap reduce toArray forEach some every find".split(" ")

export const referenceNames = ["createReference", "getReference", "disposeReference"]

// The public functions of the types that are no class. JavaScript finds them on an object with the
// name of their type.
export function groups(mod: BloodModule) {
  const found = new Map<string, { key: string; index: number }[]>()
  mod.functions.forEach(({ name, member }, index) => {
    const [owner, key] = name.split(".") as [string, string?]
    if (!member && key) found.set(owner, [...(found.get(owner) ?? []), { key, index }])
  })
  return found
}

export function exportedNames(mod: BloodModule) {
  const names = new Set(mod.functions.map((fn) => fn.name.split(".")[0]!))
  for (const type of classes(mod)) names.add(type.name)
  if (mod.references) for (const name of referenceNames) names.add(name)
  for (const type of mod.enums ?? []) names.add(type.name)
  return [...names]
}

export function constantNames(mod: BloodModule) {
  return mod.functions.flatMap((fn) => (fn.constant ? [fn.name] : []))
}

export function canBorrowInputs(fn: Binding, async: boolean) {
  // A later getter or callback can detach an earlier argument before Blood reads it.
  return (
    !async &&
    !fn.member &&
    fn.params.every(
      ({ value }) =>
        value.kind === "leaf" &&
        !value.callback &&
        !value.reference &&
        !value.opaque &&
        !value.json &&
        !value.encoding &&
        !value.list &&
        !value.recursive,
    )
  )
}

// An array is on the stack of the call, so only a vector can take over a copy from the heap.
export function snapshotElement(value: Leaf) {
  return value.owned && !value.size && !value.encoding ? value.element : undefined
}

export function externalElements(mod: BloodModule, kind: "vector" | "slice") {
  const elements = new Set<Numeric>()
  for (const { externalElement, result } of mod.functions) {
    if (!externalElement) continue
    const expected = kind === "slice" ? `[${externalElement}]` : `Vec<${externalElement}>`
    if (result === expected) elements.add(externalElement)
  }
  return elements
}

export function classes(mod: BloodModule) {
  return mod.classes ?? []
}

export function constructorOf(mod: BloodModule, { name }: ClassType) {
  return mod.functions.findIndex((fn) => fn.member?.owner === name && fn.member.kind === "new")
}

// The function that ends an instance, in a class that has one.
export function disposerOf(mod: BloodModule, { name }: ClassType) {
  return mod.functions.findIndex((fn) => fn.member?.owner === name && fn.member.dispose)
}
