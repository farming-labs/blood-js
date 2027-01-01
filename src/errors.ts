import type { SystemError } from "./types.js"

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

export function systemHelpers(errors: ReadonlySet<SystemError>) {
  return errors.size ? [errno, ...Array.from(errors, (error) => helpers[error])] : []
}
