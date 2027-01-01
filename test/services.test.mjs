import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { renderBridge } from "../dist/bridge.js"
import { parseModule } from "../dist/signatures.js"
import { services } from "../dist/types.js"

const dir = realpathSync(mkdtempSync(join(tmpdir(), "blood-js-services-")))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const example = new URL("../examples/files.blood", import.meta.url)
const source =
  readFileSync(example, "utf8") +
  `
pub fn read(file: FilePath) -> str needs { std.sys.Fs } fails { std.sys.IoError } {
    std.sys.Fs.read(file.text)?.to_str() ?? "no text"
}
pub fn write(file: FilePath, text: str) -> Result<(), std.sys.IoError> needs { std.sys.Fs } {
    try std.sys.write_text(file.text, text)
}
/// @js date
pub struct JSDate { pub milliseconds: i64 }
pub fn today() -> JSDate needs { std.sys.Clock } { JSDate { milliseconds: std.sys.Clock.wall().ns / 1000000 } }
/// @js types=i32 name=timed
pub fn timed<T: Clone>(value: T, pause: i64 = 1) -> (T, u64) needs { std.sys.Clock } {
    let start = std.sys.Clock.now()
    std.sys.Clock.sleep(std.time.millis(pause))
    (value.clone(), std.sys.Clock.now() - start)
}
pub fn random(count: u64) -> Vec<u8> needs { std.sys.Random } fails { std.os.Errno } { std.sys.Random.bytes(count)? }
pub fn variable(name: str) -> Option<str> needs { std.sys.Env } { std.sys.Env.var(name) }
pub fn machine() -> str needs { std.sys.Env, } fails { std.sys.IoError } { std.sys.Env.hostname()? }
pub fn echo() needs { std.sys.Stdio } fails { std.sys.IoError } {
    let input = std.bytes.Bytes.new()
    while std.sys.Stdio.read_in(mut input)? > 0u64 { }
    std.sys.Stdio.write_out(input)?
    std.sys.Stdio.eprintln("done")
}
pub fn run(program: str, args: Vec<str>) -> str
needs { std.sys.Process } fails { std.sys.IoError, std.sys.Nonzero } {
    let command = std.sys.command(program)
    for arg in args { command.args.push(arg.clone()) }
    std.sys.Process.run(command)?.stdout
}
/// @js async
pub fn ask(port: u16, text: str) -> str needs { std.sys.Net, std.sys.Fs } fails { std.sys.IoError } {
    let socket = std.sys.Net.connect(std.sys.SocketAddr.localhost(port), .None)?
    defer std.sys.close_quiet(move socket)
    std.sys.Net.send(socket, text)?
    std.sys.Net.shutdown_write(socket)?
    let reply = std.bytes.Bytes.new()
    while std.sys.Net.recv_upto(socket, mut reply, 1024)? > 0u64 { }
    reply.to_str() ?? "no text"
}
/// @js async
pub fn resolve(host: str) -> Vec<str> needs { std.sys.Dns } fails { std.sys.DnsError } { std.sys.Dns.resolve(host)? }
/// @js async tasks
pub fn sizes(files: Vec<str>) -> Vec<f64> needs { std.tasks.Tasks, std.sys.Fs } {
    std.tasks.par_map(files[..]) { file => (std.sys.Fs.read(file) catch { _ => [] }).len().to_f64() }
}
pub fn matching(file: FilePath, accept: str -> bool) -> u32 needs { std.sys.Fs } fails { std.sys.IoError } {
    let text = std.sys.Fs.read(file.text)?.to_str() ?? ""
    let count = 0u32
    for line in text.split("\\n") { if accept(line) { count += 1 } }
    count
}

pub struct Log { priv file: str, priv lines: u32 }
pub fn Log.new(file: FilePath) -> Log needs { std.sys.Fs } fails { std.sys.IoError } {
    std.sys.write_text(file.text, "")?
    Log { file: file.text.clone(), lines: 0 }
}
pub fn Log.add(mut log: Log, line: str) -> u32 needs { std.sys.Fs } fails { std.sys.IoError } {
    let text = std.sys.Fs.read(log.file)?.to_str() ?? ""
    std.sys.write_text(log.file, "$text$line\\n")?
    log.lines += 1
    log.lines
}
/// @js get
pub fn Log.size(log: Log) -> u64 needs { std.sys.Fs } fails { std.sys.IoError } { std.sys.Fs.read(log.file)?.len() }
/// @js iterator
pub fn Log.next(mut log: Log) -> Option<u64> needs { std.sys.Clock } {
    if log.lines == 0 { return .None }
    log.lines -= 1
    .Some(std.sys.Clock.now())
}
pub fn plain() -> u32 { 42 }

service Store { fn load(key: str) -> str fails { std.sys.IoError }; }
layer Store.Files: Store needs { std.sys.Fs } {
    fn load(key: str) -> str fails { std.sys.IoError } { std.sys.Fs.read(key)?.to_str() ?? "no text" }
}
layer Store.Memory: Store { fn load(key: str) -> str { "memory $key" } }
fn title(key: str) -> str needs { Store } fails { std.sys.IoError } {
    let text = Store.load(key)?
    "<$text>"
}
pub fn stored(key: str) -> str needs { std.sys.Fs } fails { std.sys.IoError } {
    provide { Store.Files } { title(key)? }
}
pub fn remembered(key: str) -> str fails { std.sys.IoError } {
    provide { Store.Memory } { title(key)? }
}
`
const entry = join(dir, "services.blood")
writeFileSync(entry, source)
const file = join(dir, "notes.txt")
const missing = join(dir, "missing.txt")
const text = "one\ntwo ሰላም\n"
const absent = { code: "ENOENT", path: missing, message: missing + ": No such file or directory" }
let output, api
before(() => {
  writeFileSync(file, text)
  output = build({ entry, outDir: join(dir, "native"), release: true })
  api = require(output.binary)
})

test("functions read and write files", async () => {
  const { countLines, matching, read, readText, sizes, write } = api
  assert.equal(write(file, text), undefined)
  assert.equal(readFileSync(file, "utf8"), text)
  assert.equal(read(pathToFileURL(file)), text)
  assert.equal(await countLines(file), 2)
  assert.equal(await readText(file), text)
  assert.deepEqual(
    await sizes([file, missing, file]),
    Float64Array.of(...[text, "", text].map((t) => Buffer.byteLength(t))),
  )
  assert.equal(
    matching(file, (line) => line.startsWith("t")),
    1,
  )
  const counts = Array.from({ length: 100 }, () => countLines(file))
  assert.deepEqual(new Set(await Promise.all(counts)), new Set([2]))
})

test("a function provides its own services, also on top of the ones of the system", () => {
  assert.equal(api.stored(file), `<${text}>`)
  assert.equal(api.remembered("a"), "<memory a>")
  assert.throws(() => api.stored(missing), absent)
})

test("a failure arrives as an error and the function still works", async () => {
  const { countLines, matching, read, readText, write } = api
  assert.throws(() => read(missing), absent)
  await assert.rejects(countLines(missing), absent)
  await assert.rejects(readText(missing), absent)
  const broken = join(dir, "broken.txt")
  writeFileSync(broken, Uint8Array.of(97, 98, 255))
  await assert.rejects(readText(broken), {
    code: "ERR_BLOOD_RESULT",
    message: "Malformed { at: 2 }",
  })
  assert.throws(() => matching(missing, () => true), absent)
  assert.throws(() => read(dir), { code: "EISDIR", path: dir })
  assert.throws(() => write(join(missing, "a"), ""), { code: "ENOENT" })
  assert.equal(await countLines(file), 2)
})

test("classes use services in constructors, methods, properties and iterators", () => {
  const log = new api.Log(join(dir, "log.txt"))
  assert.deepEqual([log.add("a"), log.add("b"), log.size], [1, 2, 4n])
  const times = [...log]
  assert.equal(times.length, 2)
  assert.ok(times[0] <= times[1])
  assert.throws(() => new api.Log(join(missing, "log.txt")), { code: "ENOENT" })
  assert.equal(log.size, 4n)
})

test("functions see the clock, the environment and random bytes", () => {
  const { machine, random, timed, today, variable } = api
  assert.ok(Math.abs(today() - Date.now()) < 1000)
  const [value, time] = timed(7, 20n)
  assert.equal(value, 7)
  assert.ok(time >= 20_000_000n && time < 2_000_000_000n, String(time))
  assert.ok(timed(7)[1] > 0n)
  assert.equal(random(32n).length, 32)
  assert.notDeepEqual(random(32n), random(32n))
  process.env.BLOOD_JS_TEST = "ሰላም"
  assert.equal(variable("BLOOD_JS_TEST"), "ሰላም")
  delete process.env.BLOOD_JS_TEST
  assert.equal(variable("BLOOD_JS_TEST"), null)
  assert.equal(machine(), hostname())
})

test("functions use the standard streams and run programs", () => {
  const code = `require(${JSON.stringify(output.binary)}).echo()`
  const child = spawnSync(process.execPath, ["-e", code], { input: text, encoding: "utf8" })
  assert.deepEqual([child.status, child.stdout, child.stderr], [0, text, "done\n"])
  assert.equal(api.run(process.execPath, ["--version"]), process.version + "\n")
  assert.throws(() => api.run(missing, []), absent)
  assert.throws(() => api.run(process.execPath, ["-e", "console.error('no'); process.exit(3)"]), {
    code: "ERR_BLOOD_RESULT",
    message: "Program failed with code(3): no",
  })
})

test("functions connect to a server and resolve names", async (t) => {
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const parts = []
    socket.on("data", (part) => parts.push(part))
    socket.on("end", () => socket.end("heard " + Buffer.concat(parts)))
  })
  t.after(() => server.close())
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready))
  const { port } = server.address()
  const names = Array.from({ length: 20 }, (_, i) => "caller " + i)
  const replies = await Promise.all(names.map((name) => api.ask(port, name)))
  assert.deepEqual(
    replies,
    names.map((name) => "heard " + name),
  )
  assert.ok(
    (await api.resolve("localhost")).some((address) => /^(127\.0\.0\.1|::1)$/.test(address)),
  )
  await assert.rejects(api.resolve("a b"), { code: "EINVAL", hostname: "a b" })
})

test("the bridge provides each service only where a function needs it", () => {
  const { manifest, bridge } = renderBridge(parseModule(source))
  assert.match(
    manifest,
    /caps: \[\.Fs, \.Clock, \.Random, \.Env, \.Stdio, \.Process, \.Net, \.Scheduler\]/,
  )
  assert.equal(bridge.match(/provide { std\.sys\.SystemFs }/g).length, 9)
  assert.equal(bridge.match(/provide { std\.sys\.Net\.Live, std\.sys\.SystemFs }/g).length, 1)
  assert.equal(bridge.match(/provide { std\.tasks\.PoolTasks, std\.sys\.SystemFs }/g).length, 1)
  assert.match(bridge, /-> u32 {\n    services\.plain\(\)|-> u32 {\n    files\.plain\(\)/)
  // Every layer exists, and the package has the capability for it.
  const names = Object.keys(services).filter((name) => name !== "std.tasks.Tasks")
  const all = join(dir, "all.blood")
  writeFileSync(
    all,
    "namespace all\n" +
      names.map((name, i) => `pub fn f${i}(n: u32) -> u32 needs { ${name} } { n }\n`).join(""),
  )
  const every = require(build({ entry: all, outDir: join(dir, "all") }).binary)
  for (const i of names.keys()) assert.equal(every["f" + i](i), i)
})

test("a project has to declare the capability, and WebAssembly has no services", () => {
  const project = join(dir, "project")
  mkdirSync(project)
  const entry = join(project, "files.blood")
  writeFileSync(entry, readFileSync(example))
  const outDir = join(dir, "project-out")
  const manifest = (rest) =>
    writeFileSync(join(project, "package.blood"), `Package { name: "app"${rest} }`)
  for (const rest of ["", ", caps: []", ", caps: [.Clock]"]) {
    manifest(rest)
    assert.throws(() => build({ entry, outDir }), {
      code: "ERR_BLOOD_PROJECT",
      message: "Add .Fs to the caps in package.blood. 'countLines' needs std.sys.Fs.",
    })
  }
  manifest(", caps: [.Fs]")
  assert.deepEqual(build({ entry, outDir }).exports, ["countLines", "readText"])
  const wasm = join(dir, "wasm.blood")
  writeFileSync(wasm, "namespace wasm\npub fn now() -> u64 needs { std.sys.Clock } { 0 }\n")
  assert.throws(() => buildWasm({ entry: wasm, outDir: join(dir, "wasm") }), {
    code: "ERR_BLOOD_TARGET",
    message:
      "Build this source for Node. 'now' needs std.sys.Clock, which WebAssembly does not have.",
  })
})

test("declarations do not mention services, and mistakes fail at their source line", () => {
  const types = readFileSync(output.types, "utf8")
  assert.equal(generateTypes({ entry }), types)
  assert.doesNotMatch(types, /needs|std\.sys/)
  for (const [row, place, message] of [
    ["std.sys.Signals", "2:20", /^The bridge cannot provide 'std\.sys\.Signals'\. Use /],
    ["std.sys.Fs, app.Store", "2:32", /^The bridge cannot provide 'app\.Store'\. /],
    ["std.sys.Host", "2:20", /^The bridge cannot provide 'std\.sys\.Host'\. /],
    ["std.sys.Fs std.sys.Env", "2:31", /^Expected ','\. Found std\.$/],
    ["std.tasks.Tasks", "2:8", /^Use `@js async tasks` together with `needs /],
  ])
    assert.throws(
      () => parseModule(`namespace app\npub fn f() needs { ${row} } { }`, "bad.blood"),
      (error) => {
        assert.ok(error.message.startsWith(`bad.blood:${place}: `), error.message)
        assert.match(error.message.slice(`bad.blood:${place}: `.length), message)
        return true
      },
    )
})
