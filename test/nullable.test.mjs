import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { pathToFileURL } from "node:url"
import { build, buildWasm, generateTypes } from "@farming-labs/blood-js"
import { parseModule } from "../dist/signatures.js"

const dir = mkdtempSync(join(tmpdir(), "blood-js-nullable-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const entry = join(dir, "lookup.blood")
writeFileSync(
  entry,
  readFileSync(new URL("../examples/nullable.blood", import.meta.url), "utf8") +
    `
/// @js enum number
pub enum Rank { First, Second }
pub enum Event { Skip, Assign(User) }
pub fn rank(n:Option<Rank>)->Option<Rank> { n.clone() }
pub fn event(value: Option<Event>)->Option<Event> { value.clone() }
pub fn pair(value:Option<(User,Option<Rank>)>)->Option<(User,Option<Rank>)> { value.clone() }
pub fn users(items:Vec<Option<User>>)->Vec<Option<User>> { items.clone() }
pub fn pairs(items:Vec<Option<(i64,Level)>>)->Vec<Option<(i64,Level)>> { items.clone() }
pub fn events(items:Vec<Option<Event>>)->Vec<Option<Event>> { items.clone() }
`,
)
let native, web, out
before(async () => {
  out = build({ entry, outDir: join(dir, "native"), release: true, async: ["users"] })
  native = require(out.binary)
  const w = buildWasm({ entry, outDir: join(dir, "web"), release: true })
  web = await (await import(pathToFileURL(w.esm))).instantiate(readFileSync(w.binary))
})
for (const target of ["native", "web"]) {
  test(target + " preserves nullable records, tuples and enum variants", async () => {
    const api = target === "native" ? native : web
    const ada = { name: "Ada", level: "Writer" }
    assert.equal(api.lookup(false), null)
    assert.deepEqual(api.lookup(true), ada)
    assert.equal(api.display(null), "Guest")
    assert.equal(api.display(ada), "Ada")
    assert.equal(api.display({ name: "Ki", level: null }), "Ki")
    assert.equal(api.pair(null), null)
    assert.deepEqual(api.pair([ada, null]), [ada, null])
    assert.deepEqual(api.pair([ada, api.Rank.First]), [ada, 0])
    assert.equal(api.rank(null), null)
    assert.equal(api.rank(0), 0)
    const assigned = { tag: "Assign", value: ada }
    assert.deepEqual(api.event(assigned), assigned)
    assert.equal(api.event(null), null)
    const events = [null, assigned, { tag: "Skip" }]
    assert.deepEqual(api.events(events), events)
    const rows = [null, [-42n, "Reader"]]
    assert.deepEqual(api.pairs(rows), rows)
    const users = api.users([null, ada, { name: "Grace", level: null }])
    ada.name = "Changed"
    assert.deepEqual(await users, [
      null,
      { name: "Ada", level: "Writer" },
      { name: "Grace", level: null },
    ])
    for (const item of [
      undefined,
      {},
      false,
      { name: "Missing" },
      { name: "Unknown", level: undefined },
    ])
      assert.throws(() => api.display(item), { code: "ERR_INVALID_ARG_TYPE" })
    assert.throws(() => api.rank(2), { code: "ERR_OUT_OF_RANGE" })
    assert.throws(() => api.display({ name: "Bad", level: "Admin" }), { code: "ERR_OUT_OF_RANGE" })
    await assert.rejects(async () => api.users([undefined]), { code: "ERR_INVALID_ARG_TYPE" })
    assert.equal(api.display(null), "Guest")
  })
}
test("nullable declarations require a value or explicit null", async () => {
  assert.equal(require(out.cjs).display(null), "Guest")
  assert.equal((await import(pathToFileURL(out.esm))).lookup(false), null)
  assert.equal(readFileSync(out.types, "utf8"), generateTypes({ entry, async: ["users"] }))
  writeFileSync(
    join(dir, "consumer.mts"),
    `
    import {lookup,display,users,pair,Rank,type User,type Event} from "./native/index.js"
    import {instantiate} from "./web/index.js"
    const a: User | null=lookup(true)
    const b: string=display(a)
    const c: Promise<(User | null)[]>=users([a,null])
    const d: [User,Rank | null] | null=pair([{name:"Lin",level:null},Rank.Second])
    const web=await instantiate(new Uint8Array())
    const e: Event | null=web.event(null)
    // @ts-expect-error Missing and null are distinct.
    display({name:"Ada"})
    // @ts-expect-error Undefined is not null.
    display(undefined)
    // @ts-expect-error Lookup can return null.
    const missing: User=lookup(false)
  `,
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
      "consumer.mts",
    ],
    { cwd: dir },
  )
})
test("nested options and ambiguous unions stay explicit", () => {
  const source = "namespace bad\n/// @js union\npub enum Value { Empty, Text(str) }\n"
  for (const type of ["Option<Value>", "Option<Option<Value>>", "Option<[i32]>"])
    assert.throws(() => parseModule(source + "pub fn example(v:" + type + ") {}"), /Option/)
})
