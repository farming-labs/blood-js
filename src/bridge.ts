import { baseType, isOption, type BloodFunction, type BloodModule } from "./types.js"

function wrapper(fn: BloodFunction, index: number, namespace: string): string {
  // Blood resolves locals before namespace-qualified names.
  const prefix = namespace.startsWith("bj_") ? "js_" : "bj_"
  const context = prefix + "context"
  const output = fn.result === "str" || fn.result === "Vec<u8>"
  const params: string[] = []
  const args: string[] = []
  const inputs: string[] = []
  for (const [i, { type }] of fn.params.entries()) {
    const arg = `${prefix}arg${i}`
    if (isOption(type)) {
      const present = `${prefix}present${i}`
      const option = `${prefix}option${i}`
      params.push(`${present}: bool`, `${arg}: ${baseType(type)}`)
      inputs.push(`    let ${option}: ${type} = if ${present} { .Some(${arg}) } else { .None }`)
      args.push(option)
    } else if (type === "str") {
      const text = `${prefix}text${i}`
      params.push(`${arg}: [u8]`)
      inputs.push(`    let ${text} = std.bytes.to_str(${arg}) catch { _ => { assert false; "" } }`)
      args.push(text)
    } else {
      params.push(`${arg}: ${type}`)
      args.push(arg)
    }
  }
  if (output || isOption(fn.result)) params.push(`${context}: u64`)
  const scalar = baseType(fn.result)
  const result = output || fn.result === "()" ? "" : ` -> ${scalar}`
  const lines = [
    `@export("bj_fn_${index}")`,
    `pub fn blood_js_call_${index}(${params.join(", ")})${result} {`,
    ...inputs,
  ]
  const call = `${namespace}.${fn.name}(${args.join(", ")})`
  if (output) {
    lines.push(
      `    let value = ${call}`,
      "    provide { BloodJsOutput } {",
      `        BloodJsOutput.write(${context}, value)`,
      "    }",
    )
  } else if (isOption(fn.result)) {
    lines.push(
      `    if ${call} is .Some(value) { return value }`,
      `    provide { BloodJsOutput } { BloodJsOutput.none(${context}) }`,
      `    ${scalar === "bool" ? "false" : "0" + scalar}`,
    )
  } else {
    lines.push("    " + call)
  }
  lines.push("}")
  return lines.join("\n")
}

// Copy variable-length results into the caller's buffer while Blood still owns them.
export function renderBridge(mod: BloodModule, wasm = false): { manifest: string; bridge: string } {
  const sections = [`namespace ${mod.namespace}.blood_js_bridge`]
  const symbols = mod.functions.map((_, i) => `bj_fn_${i}`)
  const imports: string[] = []
  if (mod.functions.some(({ result }) => result === "str" || result === "Vec<u8>")) {
    symbols.push("bj_write")
    imports.push('    fn write(context: u64, data: [u8]) = "bj_write"')
  }
  if (mod.functions.some(({ result }) => isOption(result))) {
    symbols.push("bj_none")
    imports.push('    fn none(context: u64) = "bj_none"')
  }
  if (imports.length) sections.push(`priv extern service BloodJsOutput {\n${imports.join("\n")}\n}`)
  const link = wasm && imports.length ? 'common: Link { ld_flags: ["--allow-undefined"] }, ' : ""
  sections.push(...mod.functions.map((fn, i) => wrapper(fn, i, mod.namespace)))
  return {
    manifest: `Package {
    name: "${mod.namespace}"
    caps: []
    ffi: Ffi { ${link}symbols: ${JSON.stringify(symbols)} }
}
`,
    bridge: sections.join("\n\n") + "\n",
  }
}
