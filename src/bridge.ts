import {
  binding,
  nameOf,
  ownerOf,
  canBorrowInputs,
  direct,
  classes,
  disposerOf,
  externalElements,
  forwards,
  snapshotElement,
  owning,
  peel,
  present,
  type Numeric,
  type Binding,
  type BloodModule,
  type ClassType,
  type Leaf,
  type Shape,
  type ScalarType,
  layouts,
  rules,
  capabilities,
  services,
  isSystemError,
  type ErrorType,
} from "./types.js"
import {
  listHelper,
  listType,
  makeDate,
  milliseconds,
  open,
  variant,
  wrap,
  type ListContext,
  type Names,
} from "./lists.js"
import { addState, keyOf, storeHelpers } from "./stores.js"
import {
  caughtText,
  messageOf,
  problemType,
  systemHelper,
  systemHelpers,
  thrown,
} from "./errors.js"

type Imports = Map<string, string>

function zero(type: ScalarType) {
  return type === "bool" ? "false" : "0" + type
}

function wireType({ type, element }: Leaf) {
  return type === "str" ? "[u8]" : type === "array" ? `[${element}]` : type
}

function wrapper(
  fn: Binding,
  index: number,
  { namespace: home, path, prefix }: Names,
  imports: Imports,
  callbacks: Imports,
  codec: (value: Shape, decode: boolean) => string,
  wasm: boolean,
  shared: boolean,
  snapshots?: Set<Numeric>,
): string {
  const params: string[] = []
  const prelude: string[] = []
  let serial = 0
  function local(label: string) {
    return prefix + label + serial++
  }
  const stores = new Map((fn.stores ?? []).map((name) => [name, local("store")]))
  for (const store of stores.values()) params.push(store + ": u64")

  // Statements for a value that JavaScript can leave out.
  function given(build: () => string) {
    const present = local("given")
    params.push(present + ": bool")
    const start = prelude.length
    const last = build()
    return { present, body: [...prelude.splice(start), last].join("\n") }
  }

  function input(value: Shape, mutable = false): string {
    const outer = peel(value)
    if (outer) return wrap(outer.layer, input(outer.content), path)
    if (value.kind === "tagged") {
      const tag = local("tag")
      params.push(tag + ": u32")
      const arms = value.variants.map((arm, i) => {
        const start = prelude.length
        const construct = (value.option ? "" : path(value.name)) + "." + variant(arm, input)
        const body = prelude.splice(start)
        const last = i === value.variants.length - 1
        if (last) body.unshift(`assert ${tag} == ${i}u32`)
        body.push(construct)
        return `${last ? "_" : i} => { ${body.join("; ")} }`
      })
      const match = `match ${tag} { ${arms.join(", ")} }`
      if (!value.option) return match
      const option = local("optional")
      prelude.push(`let ${option}: ${listType(value, path)} = ${match}`)
      return option
    }
    if (value.kind !== "leaf") {
      const required = value.fields.filter((f) => !f.fallback)
      const fields = required.map(
        (f) => (value.kind === "tuple" ? "" : f.name + ": ") + input(f.value),
      )
      const literal =
        value.kind === "tuple"
          ? `(${fields.join(", ")})`
          : `${path(value.name!)} { ${fields.join(", ")} }`
      if (required.length === value.fields.length) return literal
      // Let Blood fill in every default, then replace those that JavaScript passed.
      const record = local("record")
      prelude.push(`let ${record} = ${literal}`)
      for (const field of value.fields.slice(required.length)) {
        const { present, body } = given(() => `${record}.${field.name} = ${input(field.value)}`)
        prelude.push(`if ${present} {\n${body}\n}`)
      }
      return record
    }
    if (value.callback) {
      const { symbol, params: domain, moves, fails, caught, result } = value.callback
      const ctx = context()
      const vars = domain.map(() => local("param"))
      const args = ["context: u64", ...domain.map((p, i) => `arg${i}: ${wireType(p)}`)]
      const unit = result.type === "()"
      const bytes = result.type === "str" || result.type === "array"
      const returns = unit ? "" : " -> " + (bytes ? "u64" : result.type)
      callbacks.set(symbol, `(${args.join(", ")})${returns}`)
      const block = vars.map((v, i) => (moves?.includes(i) ? "move " + v : v)).join(", ")
      const wire = vars.map((v, i) => wireValue(domain[i]!, v))
      const invoke = `BloodJsInput.${symbol}(${[ctx, ...wire].join(", ")})`
      const ok = `BloodJsInput.ok(${ctx})`
      const verify = fails ? `if !${ok} { ${thrown.raise} }` : "assert " + ok
      if (bytes || caught) callbacks.set("copy_reply", "(context: u64, mut data: [u8]) -> bool")
      if (caught) callbacks.set("problem", "(context: u64) -> u64")
      const closure = (head: string, steps: string, answer: string) =>
        caught
          ? `{ ${block} => ${head}; if ${ok} { ${steps}.Ok(${answer || "()"}) } else { .Err(${caughtText.call(ctx)}) } }`
          : `{ ${block} => ${head}; ${verify}${answer && `; ${steps}${answer}`} }`
      if (unit) return closure(invoke, "", "")
      const raw = local("raw")
      const inLayers = (value: string) =>
        (result.layers ?? []).reduceRight((inner, layer) => wrap(layer, inner, path), value)
      const head = `let ${raw} = ${invoke}`
      if (!bytes) return closure(head, "", inLayers(typed(result, raw)))
      const reply = local("reply")
      const decoded = result.encoded
        ? `${codec(result.encoded, true)}(${reply})`
        : result.type === "str"
          ? `std.bytes.to_str(${reply}) catch { _ => { assert false; "" } }`
          : reply
      const copy = `let ${reply} = std.Vec.zeroed_u8(${raw}); assert BloodJsInput.copy_reply(${ctx}, mut ${reply}); `
      return closure(head, copy, inLayers(decoded))
    }
    if (value.instance) return borrow(value.instance)
    if (value.optional) {
      const given = local("present")
      params.push(given + ": bool")
      const expression = input(present(value))
      const option = local("optional")
      prelude.push(
        `let ${option}: ${listType(value, path)} = if ${given} { .Some(${expression}) } else { .None }`,
      )
      return option
    }
    const arg = local("arg")
    const { type } = value
    params.push(`${mutable ? "mut " : ""}${arg}: ${wireType(value)}`)
    if (mutable) return `mut ${arg}`
    let expression = typed(value, arg)
    if (value.list || value.recursive) {
      expression = `${codec(value, true)}(${arg})`
    } else if (value.json) {
      const empty = value.json.depth === 0 ? "std.json.Value.Null" : "std.Vec.new()"
      expression = `std.json.decode_bytes<${value.json.type}>(${arg}) catch { _ => { assert false; ${empty} } }`
    } else if (type === "str") {
      expression = local("text")
      prelude.push(
        `let ${expression} = std.bytes.to_str(${arg}) catch { _ => { assert false; "" } }`,
      )
    } else if (value.size) {
      // A missing array has no items to copy. The host has checked the length of any other one.
      expression = local("array")
      prelude.push(
        `let ${expression}: ${listType(value, path)} = [0${value.element}; ${value.size}]`,
        `std.slice.copy_from<${value.element}>(mut ${expression}, ${arg})`,
      )
    } else if (type === "array" && value.owned) {
      const snapshot = snapshots && snapshotElement(value)
      if (snapshot) {
        snapshots.add(snapshot)
        const handle = local("snapshot")
        params.push(`mut ${handle}: u64`)
        expression = `blood_js_take_${snapshot}(${arg}, mut ${handle})`
      } else expression = `${arg}.to_vec()`
    }
    if (value.view) return `${path(value.view)} { bytes: ${expression} }`
    if (value.encoding === "path") return `${path("FilePath")} { text: ${expression} }`
    if (value.encoding === "utf16") return `${path("UTF16String")} { units: ${expression} }`
    if (value.encoding === "latin1") return `${path("Latin1String")} { bytes: ${expression} }`
    return expression
  }

  // The value that a single number stands for.
  function typed(value: Leaf, raw: string) {
    const { reference, opaque, enumeration, refined } = value
    if (reference) return `${path("JSReference")} { slot: ${raw} }`
    if (opaque) return `${path(opaque)} { slot: ${raw} }`
    if (value.date) return makeDate(value, raw, path)
    if (refined) return `${path(refined.name)}(${raw})`
    if (!enumeration) return raw
    const name = path(enumeration.name)
    const variants = enumeration.variants.map((variant, i) => `${i} => ${name}.${variant}`)
    return `match ${raw} { ${variants.join(", ")}, _ => { assert false; ${name}.${enumeration.variants[0]} } }`
  }

  interface Loan {
    type: ClassType
    handle: string
    state: string
    shown: string
    item: string
    // Earlier parameters that can hold the same instance, because nothing changes it.
    peers: Loan[]
  }
  const loans: Loan[] = []
  function borrow(type: ClassType) {
    const own = ({ type }: { type: ClassType }) => type.mutable || type.move
    const peers = own({ type })
      ? []
      : loans.filter((loan) => loan.type.name === type.name && !own(loan))
    const state = local("state")
    const loan: Loan = {
      type,
      handle: local("handle"),
      state,
      shown: peers.length ? local("shown") : state,
      item: local("instance"),
      peers,
    }
    loans.push(loan)
    params.push(loan.handle + ": u64")
    return type.optional ? loan.shown : (type.mutable ? "mut " : "") + loan.item
  }

  function storage({ type, handle }: Loan) {
    const source = path(type.name)
    const place = `${stores.get(type.name)}, ${keyOf(type.name)}, ${handle}`
    return {
      option: `Option<${source}>`,
      take: `blood_js_take<${source}>(${place})`,
      put: (value: string) => `blood_js_put<${source}>(${place}, ${value})`,
    }
  }

  // Put back a state that the function owns but did not get.
  function restore(loan: Loan) {
    const { put } = storage(loan)
    return put("move " + (loan.type.optional ? loan.state : `.Some(move ${loan.item})`))
  }

  // Take the state out of its store for the call. Put it back afterwards, unless the function owns it.
  function lend(loan: Loan, body: string, otherwise: string) {
    const { type, handle, state, shown, item, peers } = loan
    const { option, take, put } = storage(loan)
    if (!type.optional && !peers.length && !loans.some((l) => l.peers.includes(loan)))
      return `if ${take} is .Some(${item}) {
    ${type.move ? "" : `defer ${put(`.Some(move ${item})`)}\n    `}${body}
} else ${otherwise}`
    const own = [...(type.optional ? ["0u64"] : []), ...peers.map((p) => p.handle)]
      .map((other) => `${handle} != ${other}`)
      .join(" && ")
    const lines = [
      `let ${state}: ${option} = ${own ? `if ${own} { ${take} } else { .None }` : take}`,
    ]
    if (!type.move) lines.push(`defer ${put("move " + state)}`)
    // A store lends a state once, so a repeated instance shows the state that is already out.
    if (peers.length) {
      const known = peers.map((p) => `if ${handle} == ${p.handle} { ${p.state} } else `)
      lines.push(`let ${shown}: view ${option} = ${known.join("")}{ ${state} }`)
    }
    lines.push(
      type.optional ? body : `if ${shown} is .Some(${item}) {\n    ${body}\n} else ${otherwise}`,
    )
    return lines.join("\n")
  }

  function context() {
    const id = local("output")
    params.push(id + ": u64")
    return id
  }

  function emit(value: Shape, expression: string, slot?: string): string {
    const outer = peel(value)
    if (outer) {
      const { layer, content } = outer
      const inner = open(layer, content, expression, path)
      if (layer !== "Box") return emit(content, inner, slot)
      const item = local("content")
      return `let ${item} = ${inner}\n${emit(content, item, slot)}`
    }
    const source = owning(value) ? "move " + expression : expression
    if (value.kind === "tagged") {
      const tag = context()
      imports.set("put_u32", "context: u64, data: u32")
      const arms = value.variants.map((arm, i) => {
        const writes = [`BloodJsOutput.put_u32(${tag}, ${i}u32)`]
        const pattern = variant(arm, (field) => {
          const item = local("item")
          writes.push(emit(field, item))
          return item
        })
        return `.${pattern} => { ${writes.join("\n")} }`
      })
      return `match ${source} { ${arms.join(", ")} }`
    }
    if (value.kind !== "leaf") {
      // Blood takes a linear part only out of a variable, which the name in a pattern is not.
      const whole = owning(value) ? local("whole") : expression
      const parts = value.fields.map((field) => emit(field.value, `${whole}.${field.name}`))
      return [...(owning(value) ? [`let ${whole} = ${source}`] : []), ...parts].join("\n")
    }
    if (value.type === "()") return expression
    const ctx = slot ?? context()
    if (!wasm && fn.externalElement && value === fn.result) {
      if (value.owned) return `blood_js_publish_${fn.externalElement}(${ctx}, move ${expression})`
      const op = "slice_" + fn.externalElement
      imports.set(op, `context: u64, data: [${fn.externalElement}]`)
      return `BloodJsOutput.${op}(${ctx}, ${expression})`
    }
    if (value.optional) {
      const some = local("some")
      const write = emit(present(value), some, ctx)
      imports.set("none", "context: u64")
      return `if ${source} is .Some(${some}) { ${write} } else { BloodJsOutput.none(${ctx}) }`
    }
    const table = value.owning ? local("table") : ""
    const made = (value.owning ?? []).map((name) => stores.get(name))
    const data = value.view
      ? expression + ".bytes"
      : value.encoding
        ? expression +
          "." +
          (value.encoding === "utf16" ? "units" : value.encoding === "latin1" ? "bytes" : "text")
        : value.list || value.recursive
          ? `${codec(value, false)}(${table ? [source, `mut ${table}`, ...made].join(", ") : source})`
          : value.json
            ? `std.json.encode(${expression})`
            : wireValue(value, expression)
    const variable = value.type === "str" || value.type === "array"
    const op = variable ? "write_" + (value.element ?? "u8") : "put_" + value.type
    const t = variable ? `[${value.element ?? "u8"}]` : value.type
    imports.set(op, `context: u64, data: ${t}`)
    let write = `BloodJsOutput.${op}(${ctx}, ${data})`
    if (table) {
      imports.set("write_u64", "context: u64, data: [u64]")
      write = [
        `let ${table} = std.Vec.new<u64>()`,
        write,
        `BloodJsOutput.write_u64(${context()}, ${table})`,
      ].join("\n")
    }
    return write
  }

  function wireValue(value: Shape, expr: string): string {
    const outer = peel(value)
    if (outer) return wireValue(outer.content, open(outer.layer, outer.content, expr, path))
    if (value.kind === "leaf" && value.instance) return keep(value.instance, expr)
    if (value.kind === "leaf" && value.encoded) return `${codec(value.encoded, false)}(${expr})`
    if (value.kind === "leaf" && value.date) return milliseconds(value, expr)
    if (value.kind === "leaf" && (value.opaque || value.reference)) return expr + ".slot"
    if (value.kind !== "leaf" || !value.enumeration) return expr
    const arms = value.enumeration.variants.map((variant, i) => `.${variant} => ${i}u32`)
    return `match ${expr} { ${arms.join(", ")} }`
  }

  function keep({ name, optional }: ClassType, value: string) {
    const add = (state: string) => addState(path(name), name, stores.get(name)!, state)
    if (!optional) return add(value)
    const state = local("state")
    return `if move ${value} is .Some(${state}) { ${add(state)} } else { 0u64 }`
  }

  const member = fn.member
  const args: string[] = []
  const namespace = fn.namespace ?? home
  const name = `${namespace}.${nameOf(fn, true)}`
  const typeArgs = fn.typeArgs ? `<${fn.typeArgs.join(", ")}>` : ""
  // What a callback throws is one more failure of the function.
  const errors: ErrorType[] = [
    ...(fn.error === "result" ? [{ name: "str" }] : (fn.errors ?? [])),
    ...(fn.faults?.includes("thrown") ? [thrown.error] : []),
  ]
  const several =
    errors.length > 1 && problemType("BloodJsProblem" + index, errors, path, fn.error !== "fails")
  // The values that the conditions of the function can read.
  const readable: string[] = []
  if (member?.kind === "method") {
    const type: ClassType = {
      kind: "class",
      name: ownerOf(fn, true),
      mutable: !!member.mutable,
      move: !!member.move,
    }
    const receiver = borrow(type)
    args.push((member.move ? "move " : "") + receiver)
    readable.push(receiver)
  }
  for (const [i, { value, mutable, move, fallback }] of fn.params.entries()) {
    let arg: string
    // A missing instance has no handle, which already means `.None`.
    if (!fallback || (value.kind === "leaf" && value.instance)) {
      arg = input(value, mutable)
    } else {
      const { present, body } = given(() => input(value))
      const standard = `${namespace}.blood_js_default_${index}_${i}${typeArgs}()`
      arg = local("value")
      prelude.push(
        `let ${arg}: ${listType(value, path)} = if ${present} {\n${body}\n} else { ${standard} }`,
      )
    }
    const read = fn.requires && !(value.kind === "leaf" && value.callback)
    if ((read || move) && !/^(?:mut )?\w+$/.test(arg)) {
      const id = local("value")
      prelude.push(`let ${id}: ${listType(value, path)} = ${arg}`)
      arg = id
    }
    if (read) readable.push(arg)
    args.push((move ? "move " : "") + arg)
  }
  let call = fn.constant ? name : `${name}${typeArgs}(${args.join(", ")})`
  if (several) call += "?"
  else if (fn.error === "fails") call = "try " + call
  const layers = fn.needs?.map((name) => services[name].layer)
  if (layers) call = `provide { ${layers.join(", ")} } { ${call} }`
  if (several) call = several.wrap(call)
  const scalar = direct(fn.result) ? fn.result.type : undefined
  const nativeReturn =
    !wasm && fn.externalElement && fn.result.kind === "leaf" && fn.result.owned ? "u64" : scalar
  const nothing = nativeReturn ? zero(nativeReturn) : "()"
  const unit = fn.result.kind === "leaf" && fn.result.type === "()"
  const result = local("result")
  const success = scalar
    ? wireValue(fn.result, result)
    : unit
      ? "()"
      : `provide { BloodJsOutput } {
${emit(fn.result, result)}
}`
  let body: string
  if (fn.error) {
    const ctx = context()
    imports.set("failure", "context: u64, data: [u8]")
    const report = (error: ErrorType, i: number) => {
      const lines = [`BloodJsOutput.failure(${ctx}, ${messageOf(error)})`]
      const fault = fn.faults?.[i]
      if (!fault || fault === "thrown") return lines[0]!
      if (isSystemError(error.name)) {
        const known = local("known")
        lines.push(`let ${known} = ${systemHelper(error.name)}(problem)`, emit(fault, known))
      } else lines.push(emit(fault, "problem"))
      return lines.join("\n")
    }
    let failure
    if (several) {
      const which = context()
      imports.set("put_u32", "context: u64, data: u32")
      const arms = errors.map(
        (error, i) =>
          `.E${i}(problem) => { BloodJsOutput.put_u32(${which}, ${i}u32)\n${report(error, i)} }`,
      )
      failure = `match problem {\n${arms.join(",\n")},\n}`
    } else failure = report(errors[0]!, 0)
    body = `match ${call} {
    .Ok(${unit ? "_" : result}) => { ${success} },
    .Err(problem) => {
        provide { BloodJsOutput } { ${failure} }
        ${nothing}
    }
}`
  } else if (
    unit ||
    (scalar &&
      fn.result.kind === "leaf" &&
      !fn.result.layers &&
      !fn.result.instance &&
      !fn.result.enumeration &&
      !fn.result.date &&
      !fn.result.opaque &&
      !fn.result.reference)
  ) {
    body = call
  } else {
    body = `let ${result} = ${call}\n${success}`
  }
  if (fn.params.some((p) => p.value.kind === "leaf" && p.value.callback))
    body = `provide { BloodJsInput } {\n${body}\n}`
  if (fn.requires) {
    const broken = local("broken")
    const values = readable.map((arg) => arg.replace("mut ", "")).join(", ")
    imports.set("put_u32", "context: u64, data: u32")
    body = `let ${broken} = ${namespace}.blood_js_requires_${index}${typeArgs}(${values})
if ${broken} == 0u32 {
${body}
} else {
    ${[...loans.filter((loan) => loan.type.move).map(restore), `provide { BloodJsOutput } { BloodJsOutput.put_u32(${context()}, ${broken}) }`].join("\n    ")}
    ${nothing}
}`
  }
  const otherwise = `{ assert false; ${nothing} }`
  for (const loan of loans.toReversed()) body = lend(loan, body, otherwise)
  if (shared && stores.size) body = `provide { BloodJsThread } {\n${body}\n}`
  return [
    ...(several ? [several.source, ""] : []),
    `@export("bj_fn_${index}")`,
    `pub fn blood_js_call_${index}(${params.join(", ")})${nativeReturn ? " -> " + nativeReturn : ""} {`,
    ...[...prelude, body]
      .join("\n")
      .split("\n")
      .map((line) => "    " + line),
    "}",
  ].join("\n")
}

export function renderBridge(
  mod: BloodModule,
  wasm = false,
  project?: { name: string; dependencies: string[]; caps: string[] },
  asyncNames?: ReadonlySet<string>,
): { manifest: string; bridge: string } {
  const imports: Imports = new Map()
  const callbacks: Imports = new Map()
  const lists = new Map<string, { name: string; source: string }>()
  const snapshots = new Set<Numeric>()
  const owners = classes(mod)
  const shared = !wasm && owners.some((type) => type.portable)
  const { namespace, wrappers: outside = {} } = mod
  const path = (name: string) =>
    outside[name] ?? (name.includes(".") ? name : `${namespace}.${name}`)
  const context: ListContext = {
    namespace,
    path,
    prefix: namespace.startsWith("bj_") ? "js_" : "bj_",
    owners: owners.map((type) => nameOf(type, true)),
    shared,
    recursive(value, decode) {
      const { layout } = value.recursive!
      return helper(layout, "blood_js_" + layout, shapes[layout]!, decode, value)
    },
  }
  const shapes = layouts(mod, true)
  // A type that contains itself calls its own helper, so the name has to exist before the source.
  function helper(key: string, name: string, value: Shape, decode: boolean, inside?: Leaf) {
    let known = lists.get(key)
    if (!known) {
      known = { name, source: "" }
      lists.set(key, known)
      known.source = listHelper(name, value, decode, context, inside)
    }
    return known.name
  }
  function codec(value: Shape, decode: boolean) {
    const key = (decode ? "read" : "write") + listType(value, path)
    return helper(key, "blood_js_list_" + lists.size, value, decode)
  }
  const wrappers = mod.functions.map((fn, i) => {
    const bound = binding(fn, true)
    const async = asyncNames?.has(fn.name) ?? !!fn.async
    return wrapper(
      bound,
      i,
      context,
      imports,
      callbacks,
      codec,
      wasm,
      shared,
      !wasm && !canBorrowInputs(bound, async) ? snapshots : undefined,
    )
  })
  // Nobody can handle a failure here. The garbage collector or the end of the environment asks for it.
  function close(type: ClassType, ended: string) {
    const fn = mod.functions[disposerOf(mod, type)]
    if (!fn) return `let _ = ${ended}`
    let call = `${fn.namespace ?? namespace}.${nameOf(fn, true)}(move state)`
    if (fn.error === "fails") call += " catch { _ => () }"
    else if (fn.error) call = `match ${call} { .Ok(_) => {}, .Err(_) => {} }`
    if (fn.needs)
      call = `provide { ${fn.needs.map((name) => services[name].layer).join(", ")} } { ${call} }`
    return `let states = ${ended}\n    for state in move states { ${call} }`
  }
  const symbols = mod.functions.map((_, i) => `bj_fn_${i}`)
  const sections = [`namespace ${namespace}.blood_js_bridge`]
  if (shared) {
    symbols.push("bj_pause")
    sections.push('priv extern service BloodJsThread {\n    fn pause() = "bj_pause"\n}')
  }
  const problems = mod.functions.flatMap(({ errors = [] }) => errors.map(({ name }) => name))
  sections.push(...systemHelpers(new Set(problems.filter(isSystemError))))
  if (mod.functions.some(forwards)) sections.push(thrown.source)
  if (owners.length) sections.push(storeHelpers(shared))
  for (const type of owners) {
    const state = path(nameOf(type, true))
    const key = keyOf(nameOf(type, true))
    const create = type.portable && !wasm ? "try_box_new_shared" : "try_box_new"
    const drop = `blood_js_drop<${state}>(store, ${key}, id)`
    const ended = shared ? `provide { BloodJsThread } { ${drop} }` : drop
    symbols.push("bj_store_" + type.name, "bj_drop_" + type.name)
    sections.push(
      `priv const ${key}: std.hot.BoxKey<BloodJsStore<${state}>> = std.hot.box_key<BloodJsStore<${state}>>()`,
    )
    wrappers.push(`@export("bj_store_${type.name}")
pub fn store_${type.name}() -> u64 {
    let store = BloodJsStore<${state}> { slots: Vec.new<BloodJsSlot<${state}>>(), free: 0u64, used: 0u64 }
    match move std.hot.${create}<BloodJsStore<${state}>>(move store) {
        .Ok(handle) => handle,
        .Err(unused) => {
            let BloodJsStore { slots, free: _, used: _ } = move unused
            blood_js_empty<BloodJsSlot<${state}>>(move slots)
            0u64
        },
    }
}

@export("bj_drop_${type.name}")
pub fn drop_${type.name}(store: u64, id: u64) -> bool {
    ${close(type, ended)}
    true
}`)
  }
  for (const type of rules(mod)) {
    symbols.push("bj_rule_" + type.name)
    wrappers.push(`@export("bj_rule_${type.name}")
pub fn rule_${type.name}(value: ${type.base}) -> bool {
    ${path(nameOf(type, true))}.check(value) is .Some(_)
}`)
  }
  for (const element of snapshots) {
    symbols.push(`bj_snapshot_${element}`)
    wrappers.push(`@export("bj_snapshot_${element}")
pub fn blood_js_snapshot_${element}(data: [${element}]) -> u64 {
    match std.hot.try_box_new_shared<Vec<${element}>>(data.to_vec()) {
        .Ok(handle) => handle,
        .Err(_) => 0u64,
    }
}

priv fn blood_js_take_${element}(fallback: [${element}], mut handle: u64) -> Vec<${element}> {
    if handle == 0u64 { return fallback.to_vec() }
    match std.hot.try_box_into_inner<Vec<${element}>>(handle) {
        .Some(data) => { handle = 0u64; data },
        .None => { assert false; std.Vec.new<${element}>() },
    }
}`)
  }
  const external = wasm ? new Set<Numeric>() : externalElements(mod, "vector")
  for (const element of new Set([...snapshots, ...external])) {
    symbols.push(`bj_vector_drop_${element}`)
    wrappers.push(`@export("bj_vector_drop_${element}")
pub fn blood_js_drop_${element}(owner: u64) -> bool {
    std.hot.try_box_drop<Vec<${element}>>(owner)
}`)
  }
  for (const element of external) {
    imports.set(`write_${element}`, `context: u64, data: [${element}]`)
    imports.set(`view_${element}`, `context: u64, mut bytes: [${element}]`)
    wrappers.push(`priv fn blood_js_publish_${element}(context: u64, move data: Vec<${element}>) -> u64 needs { BloodJsOutput } {
    if data.len() == 0u64 { return 0u64 }
    BloodJsOutput.view_${element}(context, mut data)
    match std.hot.try_box_new_shared<Vec<${element}>>(move data) {
        .Ok(owner) => owner,
        .Err(original) => { BloodJsOutput.write_${element}(context, original); 0u64 },
    }
}`)
  }
  if (imports.size) {
    const methods = Array.from(imports, ([name, params]) => {
      symbols.push("bj_" + name)
      return `    fn ${name}(${params}) = "bj_${name}"`
    })
    sections.push(`priv extern service BloodJsOutput {\n${methods.join("\n")}\n}`)
  }
  if (callbacks.has("problem")) sections.push(caughtText.source)
  if (callbacks.size) {
    callbacks.set("ok", "(context: u64) -> bool")
    const methods = Array.from(callbacks, ([name, sig]) => {
      const symbol = name === "ok" ? "bj_callback_ok" : "bj_" + name
      symbols.push(symbol)
      return `    fn ${name}${sig} = "${symbol}"`
    })
    sections.push(`priv extern service BloodJsInput {\n${methods.join("\n")}\n}`)
  }
  const link =
    wasm && (imports.size || callbacks.size)
      ? 'common: Link { ld_flags: ["--allow-undefined"] }, '
      : ""
  const required = new Set(capabilities(mod).map(({ cap }) => cap))
  const caps = "[" + (project?.caps ?? [...required]).map((c) => "." + c).join(", ") + "]"
  const packages = (project?.dependencies ?? []).map(
    (name) => `Dep { name: ${JSON.stringify(name)}, caps: ${caps} }`,
  )
  const deps = project ? `\n    deps: [${packages.join(", ")}]` : ""
  return {
    manifest: `Package {
    name: ${JSON.stringify(project?.name ?? mod.namespace)}
    caps: ${caps}${deps}
    ffi: Ffi { ${link}symbols: ${JSON.stringify(symbols)} }
}
`,
    bridge:
      [...sections, ...Array.from(lists.values(), (h) => h.source), ...wrappers].join("\n\n") +
      "\n",
  }
}
