import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { buildWasm } from "@farming-labs/blood-js"

async function loadPage(t, entry) {
  const outDir = mkdtempSync(join(tmpdir(), "blood-js-browser-"))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  const { binary } = buildWasm({
    entry,
    outDir,
    release: true,
  })
  const browser = await chromium.launch({ channel: "chrome" })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const files = new Set(["index.js", "runtime.js", basename(binary)])
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname.slice(1)
    if (path === "") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
    if (!files.has(path)) return route.abort()
    return route.fulfill({
      path: join(outDir, path),
      contentType: path.endsWith(".wasm") ? "application/wasm" : "text/javascript",
    })
  })
  await page.goto("https://example.test/")
  return page
}

test("Chrome imports a standalone build and fetches its WebAssembly bytes", async (t) => {
  const page = await loadPage(t, fileURLToPath(new URL("../examples/math.blood", import.meta.url)))
  const result = await page.evaluate(async () => {
    const { instantiate, url } = await import("./index.js")
    const math = await instantiate(await (await fetch(url)).arrayBuffer())
    return [math.add(20, 22), math.greet("世界"), math.sum(Uint8Array.of(1, 2, 3))]
  })
  assert.deepEqual(result, [42, "Hello, 世界!", 6n])
})

test("Chrome calls a class, typed callbacks, a record and a recoverable error", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-js-web-fixture-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const entry = join(dir, "bindings.blood")
  const examples = [
    "counter",
    "callbacks",
    "records",
    "objects",
    "json",
    "text",
    "dates",
    "enums",
    "unions",
    "nullable",
    "collections",
    "constants",
    "iterators",
    "instances",
    "search",
    "defaults",
    "errors",
    "names",
    "retry",
    "table",
    "router",
    "outline",
    "drawing",
    "mixer",
    "causes",
    "signing",
    "orders",
    "playlist",
    "ledger",
  ].map((name) =>
    readFileSync(new URL(`../examples/${name}.blood`, import.meta.url), "utf8")
      .replace(/^(\/\/\/ @js camelCase\n)?namespace \w+\s*/, "")
      .replace("@js async iterator", "@js iterator"),
  )
  // The example for this needs a file, which a page cannot open.
  examples.push(`
pub linear struct Door { priv name: str }
pub fn Door.new(name: str) -> Door { Door { name: name.clone() } }
/// @js dispose
pub fn Door.shut(move door: Door) -> Result<(), str> {
    let Door { name } = move door
    .Err("The $name sticks.")
}`)
  writeFileSync(entry, "/// @js camelCase\nnamespace bindings\n" + examples.join("\n"))
  const page = await loadPage(t, entry)
  const result = await page.evaluate(async () => {
    const { instantiate, url } = await import("./index.js")
    const api = await instantiate(await (await fetch(url)).arrayBuffer())
    const counter = new api.Counter(20)
    counter.current = 40
    const n = counter.add(2)
    const current = counter.current
    counter.dispose()
    const errors = []
    try {
      counter.value()
    } catch (e) {
      errors.push(e.code)
    }
    try {
      api.divide(1, 0)
    } catch (e) {
      errors.push(e.code)
    }
    try {
      api.reserve(3, 5)
    } catch (e) {
      errors.push(e.code, e.value, e.message)
    }
    try {
      api.quantity("ten")
    } catch (e) {
      errors.push(e instanceof SyntaxError, e.code)
    }
    const values = Float64Array.of(0, 1.25, -7.5, 0)
    const record = api.echo({
      station: "ሰላም",
      unit: "Celsius",
      note: null,
      values: values.subarray(1, 3),
    })
    values.fill(0)
    const events = []
    api.visit(Int16Array.of(-1, 3), (n) => events.push(n))
    const obj = { name: Symbol() }
    const seed = new Uint8Array(32)
    const signature = api.sign(seed, Uint8Array.of(1, 2))
    return {
      collections: [
        api.tally(["b", "a", "b"]),
        api.best({ __proto__: null, low: 0.5, high: 2.5 }),
        [...api.merge(new Set(["z", "b"]), new Set(["a"]))],
      ],
      constants: [api.DEFAULT_SIZE, String(api.MAX_TOTAL)],
      primes: [[...new api.Primes(20)], Array.from(new api.Batches(20, 5), (b) => b.length)],
      releases: [
        api.parseVersion("1.4"),
        api.parseVersion("1.4.2").compatible().text,
        new api.Range("2.0.0").minimum() instanceof api.Version,
        new api.Range("1.4.2").includes(new api.Version(1, 9, 0)),
        api.newest(new api.Version(1, 9, 0), api.parseVersion("1.10.0")).text,
        ...api.findVersions("1.4.2 or 2.0.0").map((version) => version.text),
      ],
      search: [[...new api.Index("to be or not to be").find("be")], typeof api.Matches],
      layout: [
        api.wrap("one two three", { width: 8 }),
        api.wrap("one two", { width: 1, indent: "> ", limit: undefined }),
        api.rule(undefined, "=").length,
      ],
      names: [api.cacheControl({ maxAge: 60 }), api.Scope.Private],
      retry: api.retryDelay(30, { maxDelayMs: 2000 }),
      table: new api.Table(["a"]).row(["b"]).row(["c"]).toString(),
      router: new api.Router().add({ match: "/", to: "a", default: true }).find("x"),
      outline: api.contents(api.outline("# a\n## b\n# c")),
      drawing: [api.bounds({ type: "circle", x: 1, y: 2, radius: 1 })].map((shape) => shape.type),
      mixer: api.fade([{ name: "lead" }], 0.5),
      causes: api.trace("a: b"),
      signing: [
        signature.length,
        api.verify(api.publicKey(seed), Uint8Array.of(1, 2), signature),
        api.fingerprint(api.publicKey(seed)),
      ],
      orders: api.containing(7n, [{ id: api.OrderId.parse("#5"), products: [7n] }]),
      playlist: (() => {
        const song = { title: "a", seconds: 1 }
        const list = new api.Playlist([song])
        list.add(api.Song.rename(song, "b"))
        const more = new api.Playlist([{ title: "c", seconds: 2 }])
        list.append(more)
        const titles = list.titles
        const songs = list.finish()
        try {
          more.finish()
        } catch (error) {
          return [...titles, song.title, songs.length, error.code]
        }
      })(),
      door: (() => {
        const door = new api.Door("gate")
        try {
          door.dispose()
        } catch (error) {
          door.dispose()
          return error.message
        }
      })(),
      ledger: (() => {
        const ledger = new api.Ledger()
        ledger.add(["tea", "bread"], (thing) => BigInt(thing.length))
        try {
          ledger.add(["tea", "milk"], () => {
            throw new RangeError("No price.")
          })
        } catch (error) {
          const problems = ledger.addKnown(["tea", "milk"], (thing) => {
            if (thing === "milk") throw error
            return 2n
          })
          return [error.name, error.message, problems, ledger.total]
        }
      })(),
      nullable: [api.display(api.lookup(false)), api.lookup(true)],
      union: [api.toggle(true), api.toggle(null), api.describeInput("ሰላም")],
      choices: [
        api.advance(api.Status.Waiting),
        api.high(api.Priority.High),
        Object.isFrozen(api.Priority),
        api.httpStatus("Waiting"),
      ],
      time: api.addMinutes(new Date(-59958), 1).getTime(),
      trial: api.startTrial(new Date(-1), 2).end.getTime(),
      text: [api.wide("海"), api.latin("café"), api.file(new URL("file:///a%20b"))],
      rows: api.matrix([["ሰላም", "海"], []]),
      mixed: api.groups([null, { x: true }, ["a", 1]]),
      json: api.copyJson({ text: api.labels(["ሰላም", "海"]), flags: api.flags([false, true]) }),
      identity: api.project(obj, (value, key) => value[key]) === obj.name,
      n,
      current,
      errors,
      events,
      twice: api.twice(40, (x) => x + 1),
      ratio: api.divide(84, 2),
      label: api.decorate("海\0", (s, n) => s + n),
      plan: api.plan(["a.txt", "b.tmp", "c.md"], ({ path, index, total }) => {
        if (path.endsWith(".tmp")) return { tag: "Skip" }
        if (index) return { tag: "Rename", value: { to: `${total}.md` } }
        return { tag: "Keep" }
      }),
      bytes: [...api.transformBytes(Uint8Array.of(1, 42, 3), (view) => view.subarray(1, 2))],
      event: api.summarize({ tag: "Update", value: record }),
      record: { ...record, values: Array.from(record.values) },
    }
  })
  assert.deepEqual(result, {
    collections: [{ b: 2, a: 1 }, "high", ["a", "b", "z"]],
    constants: [20, "1099511627776"],
    primes: [
      [2, 3, 5, 7, 11, 13, 17, 19],
      [5, 3],
    ],
    releases: [null, "^1.4.2", true, true, "1.10.0", "1.4.2", "2.0.0"],
    search: [[3, 16], "function"],
    layout: [["one two", "three"], ["> one", "> two"], 40],
    names: ["public, max-age=60", "private"],
    retry: 2000,
    table: "| a |\n| --- |\n| b |\n| c |",
    router: "a",
    outline: "- a\n  - b\n- c\n",
    drawing: ["rect"],
    mixer: [{ name: "lead", volume: 0.5 }],
    causes: { message: "a", cause: { message: "b", cause: null } },
    signing: [64, true, ["139e", "3940", "e64b", "5491"]],
    orders: [5n],
    playlist: ["a", "b", "c", "a", 3, "ERR_BLOOD_DISPOSED"],
    door: "The gate sticks.",
    ledger: ["RangeError", "No price.", ["No price."], 10n],
    nullable: ["Guest", { name: "Ada", level: "Writer" }],
    union: [false, 0, "ሰላም"],
    choices: ["Ready", true, true, 202],
    time: 42,
    trial: 172799999,
    text: ["海", "café", "/a b"],
    rows: [["ሰላም", "海"], []],
    mixed: [null, { x: true }, ["a", 1]],
    json: { text: ["ሰላም", "海"], flags: [false, true] },
    identity: true,
    n: 42,
    current: 42,
    errors: [
      "ERR_BLOOD_DISPOSED",
      "ERR_BLOOD_RESULT",
      "OutOfStock",
      { left: 3 },
      "Only 3 items are left.",
      true,
      "Malformed",
    ],
    events: [-1, 3],
    twice: 42,
    ratio: 42,
    label: "海\0" + "12",
    plan: ["a.txt", "3.md"],
    bytes: [42],
    event: { tag: "Message", value: "ሰላም" },
    record: { station: "ሰላም", unit: "Celsius", note: null, values: [1.25, -7.5] },
  })
})

test("Chrome keeps opaque handles and byte views distinct across Wasm calls", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-views-web-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const entry = join(dir, "collections.blood")
  const declarations = [
    "arrays",
    "typed-values",
    "views",
    "references",
    "externals",
    "inplace",
  ].map((name) =>
    readFileSync(new URL(`../examples/${name}.blood`, import.meta.url), "utf8").replace(
      /^namespace \w+\s*/,
      "",
    ),
  )
  writeFileSync(entry, "namespace collections\n" + declarations.join("\n"))
  const page = await loadPage(t, entry)
  const result = await page.evaluate(async () => {
    const { instantiate, url } = await import("./index.js")
    const api = await instantiate(await (await fetch(url)).arrayBuffer())
    const value = { key: Symbol("id") }
    const counter = api.Counter(20)
    const ref = api.createReference(value)
    const bookmark = new api.Bookmark(ref)
    const row = api.rows([BigInt64Array.of(-1n, 2n ** 62n)])
    const bytes = Uint8Array.of(255, 20, 22, 0)
    const view = api.view(new DataView(bytes.buffer, 1, 2))
    const destination = new Uint8Array(4)
    api.fill(destination, 127)
    api.copyInto(bytes.subarray(1, 3), destination.subarray(1, 3))
    bytes.fill(0)
    const [stored, sym] = api.values([value, value.key])
    try {
      return [
        api.Counter.add(counter, 22),
        api.getReference(bookmark.read()) === value,
        api.key(sym) === value.key && stored === value,
        api.applyIntegerTwice(-(1n << 4096n), (x) => x + 1n) === -(1n << 4096n) + 2n,
        api.current(globalThis) === globalThis,
        Array.from(row[0]),
        Array.from(new Uint8Array(view.buffer)),
        Array.from(destination),
      ]
    } finally {
      bookmark.dispose()
      api.disposeReference(ref)
      api.Counter.dispose(counter)
    }
  })
  assert.deepEqual(result, [
    42,
    true,
    true,
    true,
    true,
    [-1n, 2n ** 62n],
    [20, 22],
    [127, 20, 22, 127],
  ])
})
