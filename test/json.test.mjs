import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm } from "@farming-labs/blood-js"

const dir = mkdtempSync(join(tmpdir(), "blood-values-"))
const entry = join(dir, "values.blood")
const require = createRequire(import.meta.url)
let native, web
after(() => rmSync(dir, { recursive: true, force: true }))
before(async () => {
  const code =
    readFileSync(new URL("../examples/json.blood", import.meta.url), "utf8") +
    `
pub fn cube(values: Option<Vec<Vec<Vec<bool>>>>) -> Option<Vec<Vec<Vec<bool>>>> { values.clone() }
pub fn batch(values: (Vec<Vec<bool>>, Vec<Vec<std.json.Value>>)) -> (Vec<Vec<bool>>, Vec<Vec<std.json.Value>>) { values.clone() }
/// @js types=Vec<Vec<str>> name=grid
pub fn nested<T: Clone>(items:T) -> T { items.clone() }
pub fn maybe(values: Option<Vec<str>>) -> Option<Vec<str>> { values.clone() }
pub struct Page { pub title: str, pub doc: std.json.Value, pub labels: Vec<str> }
pub fn pass(page: Page) -> Page { page.clone() }
pub fn saved(input: [u8], value: std.json.Value) -> Vec<u8> {
    assert value.is_object()
    input.to_vec()
}
/// @js types=Vec<str> name=names
pub fn identity<T: Clone>(x:T) -> T { x.clone() }
/// @js types=str name=words
pub fn list<T: Clone>(xs: Vec<T>) -> Vec<T> { xs.clone() }
`
  writeFileSync(entry, code)
  const wasm = buildWasm({ entry, outDir: join(dir, "web") })
  web = await (await import(pathToFileURL(wasm.esm))).instantiate(readFileSync(wasm.binary))
  writeFileSync(
    entry,
    code +
      `
/// @js async
pub fn queued_rows(values: Vec<Vec<str>>) -> Vec<Vec<str>> { values.clone() }
/// @js async
pub fn queued(page: Page) -> Page { page.clone() }
`,
  )
  native = require(build({ entry, outDir: join(dir, "native"), release: true }).binary)
})
for (const runtime of ["native", "web"]) {
  test(runtime + " inspects ordinary JSON and returns typed string and boolean arrays", () => {
    const api = runtime === "native" ? native : web
    const doc = { items: [null, 1.25, false, { ["__proto__"]: 42 }], id: "ሰላም\0海", n: -7 }
    assert.equal(api.count(doc), 3n)
    for (const value of [doc, [], {}, true, false, 0, "", null, ["🦀", 42], 1.25e-10]) {
      assert.deepEqual(api.copy_json(value), value)
    }
    const labels = ["a", "b\0c", "世界", ""]
    assert.deepEqual(api.labels(labels), labels)
    assert.deepEqual(api.names(labels), labels)
    assert.deepEqual(api.words(labels), labels)
    assert.deepEqual(api.flags([true, false, true]), [true, false, true])
    assert.deepEqual(api.flags([]), [])
    assert.deepEqual(api.maybe(null), null)
    assert.deepEqual(api.maybe([]), [])
    assert.deepEqual(api.maybe(labels), labels)
    const page = { doc, title: "test", labels }
    assert.deepEqual(api.pass(page), page)
    const data = Uint8Array.of(1, 2, 3)
    let reads = 0
    assert.deepEqual(
      [
        ...api.saved(data, {
          get title() {
            reads++
            structuredClone(data.buffer, { transfer: [data.buffer] })
            return "ok"
          },
        }),
      ],
      [1, 2, 3],
    )
    assert.equal(reads, 1)
  })
  test(runtime + " validates typed rows using a single snapshot", () => {
    const api = runtime === "native" ? native : web
    const rows = [[], ["a", "b"], [""], ["海", "a\0b"]]
    assert.deepEqual(api.matrix(rows), rows)
    assert.deepEqual(api.grid(rows), rows)
    const values = [null, false, { x: [1, "a"] }, ["a", null]]
    assert.deepEqual(api.groups(values), values)
    const tuple = [
      [[true], [], [false, true]],
      [values, []],
    ]
    assert.deepEqual(api.batch(tuple), tuple)
    assert.equal(api.cube(null), null)
    assert.deepEqual(api.cube([[], [[true], []]]), [[], [[true], []]])
    let reads = 0
    const row = Object.defineProperty([], 0, {
      get() {
        reads++
        return "once"
      },
    })
    assert.deepEqual(api.matrix([row]), [["once"]])
    assert.equal(reads, 1)
    const reason = new Error("row getter")
    const broken = Object.defineProperty([], 0, {
      get() {
        throw reason
      },
    })
    assert.throws(
      () => api.matrix([broken]),
      (e) => e === reason,
    )
    for (const bad of [
      null,
      {},
      ["flat"],
      [null],
      [[0]],
      [[[]]],
      [Array(1)],
      Array(1),
      [[undefined]],
    ]) {
      assert.throws(() => api.matrix(bad), { code: "ERR_INVALID_ARG_TYPE" })
    }
    assert.throws(() => api.cube([[[0]]]), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => api.groups({}), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => api.groups(Object.assign([], { toJSON: () => 42 })), {
      code: "ERR_INVALID_ARG_TYPE",
    })
    assert.deepEqual(api.matrix([[]]), [[]])
  })
  test(runtime + " rejects invalid values without losing the next call", () => {
    const api = runtime === "native" ? native : web
    const cycle = {}
    cycle.child = cycle
    for (const bad of [
      cycle,
      undefined,
      1n,
      () => true,
      { f: () => true },
      [undefined],
      { n: NaN },
      Infinity,
      Symbol(),
      new Map(),
    ]) {
      assert.throws(() => api.copy_json(bad))
    }
    for (const value of [[true], 17, {}, ["a", 1], Array(2), null]) {
      assert.throws(() => api.labels(value), { code: "ERR_INVALID_ARG_TYPE" })
    }
    assert.throws(() => api.flags([false, 0]), { code: "ERR_INVALID_ARG_TYPE" })
    const page = { title: "", doc: 1, labels: [] }
    const serialized = {
      toJSON() {
        assert.throws(() => api.labels([1]), { message: /`values`/ })
        return NaN
      },
    }
    for (const [name, argument, path] of [
      ["copy_json", NaN, "value"],
      ["labels", [1], "values"],
      ["groups", [NaN], "values"],
      ["matrix", [[NaN]], "rows"],
      ["pass", { ...page, doc: { n: NaN } }, "page.doc"],
      ["pass", { ...page, doc: serialized }, "page.doc"],
      ["pass", { ...page, labels: ["", false] }, "page.labels"],
    ])
      assert.throws(
        () => api[name](argument),
        (error) => error.message.endsWith(`for argument \`${path}\`.`),
        path,
      )
    const reason = new Error("getter")
    assert.throws(
      () =>
        api.copy_json({
          get key() {
            throw reason
          },
        }),
      (e) => e === reason,
    )
    assert.deepEqual(api.copy_json({ ok: true }), { ok: true })
  })
}
test("workers receive snapshots and declarations check structured values", async () => {
  const rows = [["original"]]
  const work = native.queued_rows(rows)
  rows[0][0] = "later"
  assert.deepEqual(await work, [["original"]])
  await assert.rejects(native.queued_rows([false]), { code: "ERR_INVALID_ARG_TYPE" })
  const doc = { id: 42 }
  const promise = native.queued({ title: "a", doc, labels: ["yes"] })
  doc.id = 7
  assert.deepEqual(await promise, { title: "a", doc: { id: 42 }, labels: ["yes"] })
  await assert.rejects(native.queued({ title: "a", doc: { n: 1n }, labels: [] }))
  writeFileSync(
    join(dir, "app.mts"),
    `
 import {copy_json,labels,flags,queued,matrix,cube,groups,queued_rows} from "./native/index.js"
 import {instantiate} from "./web/index.js"
 const api=await instantiate(new Uint8Array())
 const result:string[]=labels(["a","b"])
 const rows:string[][]=matrix([["a"],[]])
 const nested:boolean[][][] | null=cube(null)
 const data=groups([{x:null},["hello"]])
 api.matrix(await queued_rows(rows))
 // @ts-expect-error The inner rows must be arrays.
 api.matrix(["a"])
 // @ts-expect-error A nested boolean must retain its type.
 cube([[["bad"]]])
 // @ts-expect-error JSON arrays cannot contain BigInts.
 groups([1n])
 const yes:boolean[]=flags([true,false])
 copy_json({ok:true,items:[null,42]})
 api.copy_json(await queued({doc:{},labels:[],title:"a"}).then(page=>page.doc))
 // @ts-expect-error JSON cannot represent BigInt.
 copy_json({n:1n})
 // @ts-expect-error A string array cannot contain booleans.
 api.labels([true])`,
  )
  execFileSync(
    process.execPath,
    [
      require.resolve("typescript/bin/tsc"),
      "--strict",
      "--noEmit",
      "--module",
      "nodenext",
      "--target",
      "es2022",
      "app.mts",
    ],
    { cwd: dir, stdio: "inherit" },
  )
})
