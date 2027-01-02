import type { ErrorType, SystemError } from "./types.js"

// The names that Node has for the failures of the system. Blood only keeps the number of some.
const io = {
  NotFound: "ENOENT",
  Denied: "EACCES",
  NotPermitted: "EPERM",
  Exists: "EEXIST",
  NotDir: "ENOTDIR",
  IsDir: "EISDIR",
  NotEmpty: "ENOTEMPTY",
  Invalid: "EINVAL",
  TimedOut: "ETIMEDOUT",
  WouldBlock: "EAGAIN",
  BrokenPipe: "EPIPE",
  UnexpectedEof: "EOF",
}
const dns = {
  InvalidHost: "EINVAL",
  NotFound: "ENOTFOUND",
  TemporaryFailure: "EAI_AGAIN",
  ServerFailure: "EAI_FAIL",
  OutOfMemory: "EAI_MEMORY",
  Platform: "ERR_BLOOD_RESULT",
}

// The failure of a callback that has thrown. JavaScript keeps the exception.
const exception = "BloodJsThrown"

const errno = `priv fn blood_js_errno(code: i32) -> str {
    let name = std.os.Errno { code }.name()
    if name == "" { "ERR_BLOOD_RESULT" } else { name }
}`

const arms = (codes: Record<string, string>, arm: (kind: string, code: string) => string) =>
  Object.entries(codes)
    .map(([kind, code]) => `        .${arm(kind, JSON.stringify(code))},`)
    .join("\n")

// Each helper reads the properties of the JavaScript error from the error in Blood.
const helpers: Record<SystemError, string> = {
  "std.os.Errno": `priv struct BloodJsErrno { code: str }

priv fn blood_js_Errno(problem: std.os.Errno) -> BloodJsErrno {
    BloodJsErrno { code: blood_js_errno(problem.code) }
}`,
  "std.sys.IoError": `priv struct BloodJsIoError { code: str, path: str }

priv fn blood_js_IoError(problem: std.sys.IoError) -> BloodJsIoError {
    let code = match problem.kind {
${arms(io, (kind, code) => `${kind} => ${code}`)}
        .Other { code } => blood_js_errno(code),
    }
    BloodJsIoError { code, path: problem.path.clone() }
}`,
  "std.sys.DnsError": `priv struct BloodJsDnsError { code: str, hostname: str }

priv fn blood_js_DnsError(problem: std.sys.DnsError) -> BloodJsDnsError {
    match problem {
${arms(dns, (kind, code) => `${kind} { host, .. } => BloodJsDnsError { code: ${code}, hostname: host.clone() }`)}
    }
}`,
}

export function systemHelper(error: SystemError) {
  return "blood_js_" + error.slice(error.lastIndexOf(".") + 1)
}

// Blood has no text for two of its errors, and shows an `Errno` only as a number.
const messages = new Map([
  ["str", "problem"],
  [exception, '""'],
  ["std.DivByZero", '"Division by zero"'],
  ["std.os.Errno", "problem.message()"],
  [
    "std.sys.Nonzero",
    '"Program failed with ${problem.output.status}: ${problem.output.stderr.trim()}"',
  ],
])
export function messageOf({ name }: ErrorType) {
  return messages.get(name) ?? '"$problem"'
}

export const thrown = {
  error: { name: exception, parts: [{ variant: "Exception", fields: [], named: false }] },
  source: `priv enum ${exception} { Exception }`,
  raise: `fail ${exception}.Exception`,
} satisfies { error: ErrorType; source: string; raise: string }

// The message of what a callback has thrown, if it returns a `Result` in Blood.
export const caughtText = {
  call: (context: string) => `blood_js_caught(${context})`,
  source: `priv fn blood_js_caught(context: u64) -> str needs { BloodJsInput } {
    let text = std.Vec.zeroed_u8(BloodJsInput.problem(context))
    assert BloodJsInput.copy_reply(context, mut text)
    std.bytes.to_str(text) catch { _ => { assert false; "" } }
}`,
}

/**
 * Put one of several errors into an enum of the bridge, which states its type. Blood only binds a
 * caught error to a name if no other type is left, so take the others apart and build them again.
 * A `Result` already has its error, so only catch the exception of a callback beside it.
 */
export function problemType(
  name: string,
  errors: ErrorType[],
  path: (name: string) => string,
  result = false,
) {
  const typeOf = (error: ErrorType) =>
    error === thrown.error || error.name === "str" ? error.name : path(error.name)
  const arms = errors.map((error, i) => {
    const arm = (pattern: string) => `${pattern} => .Err(${name}.E${i}(${pattern}))`
    if (result && error !== thrown.error) return []
    if (!error.parts) return arm("problem")
    return error.parts.map(({ variant, fields, named }) => {
      const items = fields.map((field, n) => `${named ? field + ": " : ""}item${n}`).join(", ")
      const data = named ? ` { ${items} }` : items && `(${items})`
      return arm(typeOf(error) + (variant ? "." + variant : "") + data)
    })
  })
  const last = errors.findIndex(({ parts }) => !parts)
  if (last >= 0) arms.push(...arms.splice(last, 1))
  const first = errors[0]!
  const ok = result
    ? `move value: Result<T, ${typeOf(first)}>) -> Result<T, ${name}> {
    match move value { .Ok(item) => .Ok(move item), .Err(problem) => .Err(${name}.E0(problem)) }
}`
    : `move value: T) -> Result<T, ${name}> { .Ok(move value) }`
  return {
    source: `priv enum ${name} { ${errors.map((error, i) => `E${i}(${typeOf(error)})`).join(", ")} }

priv fn ${name}.ok<T: ?Discard>(${ok}`,
    wrap: (call: string) => `try { ${name}.ok(${call}) } catch {\n${arms.flat().join(",\n")},\n}`,
  }
}

export function systemHelpers(errors: ReadonlySet<SystemError>) {
  return errors.size ? [errno, ...Array.from(errors, (error) => helpers[error])] : []
}
