import assert from "node:assert/strict"
import test from "node:test"

import { parseModule } from "../dist/signatures.js"

test("reads only explicit public functions and preserves argument order", () => {
  const module = parseModule(`
    /// Example.
    namespace data.codecs;
    priv fn helper<T>(x: T) -> T { x }
    fn internal() {}
    pub struct Item { pub i: u64 }
    pub service Math { pub fn hidden() -> i32 }
    @inline(always)
    pub fn
      encode(
        input: [ u8 ], // bytes to encode
        prefix: str,
      ) -> Vec < u8 > {
        if prefix.len() > 0 { return [] }
        []
      }
    pub fn flush() {}
    pub fn done() -> () { () }
  `)
  assert.deepEqual(module, {
    namespace: "data.codecs",
    functions: [
      {
        name: "encode",
        params: [
          { name: "input", type: "[u8]" },
          { name: "prefix", type: "str" },
        ],
        result: "Vec<u8>",
      },
      { name: "flush", params: [], result: "()" },
      { name: "done", params: [], result: "()" },
    ],
  })
})

test("ignores fake declarations in comments and Blood literals", () => {
  const mod = parseModule(`
    // pub fn fake() { }
    namespace fixture
    test "pub fn fake() { }" {
      let ch = '}'
      let bytes = b"\${ }"
      let raw = r#" } " pub fn fake() { } "#
      let block = """
        } pub fn fake() {
        """
      let nested = "\${if true { "}" } else { "{" }}"
      let escaped = "\\" } pub fn fake() {"
      // }
    }
    pub fn answer() -> i32 { 42 }
  `)
  assert.deepEqual(mod.functions, [{ name: "answer", params: [], result: "i32" }])
})

test("reads each supported scalar input and output", () => {
  for (const type of ["i32", "i64", "u32", "u64", "f32", "f64", "str", "bool"]) {
    const { functions } = parseModule(`namespace testmod
      pub fn echo(value: ${type}) -> ${type} { value }
    `)
    assert.deepEqual(functions, [{ name: "echo", params: [{ name: "value", type }], result: type }])
  }
})

test("normalizes scalar options in parameters and results", () => {
  const mod = parseModule(
    "namespace demo\npub fn find(x: Option < u64 >) -> Option < i32 > { .None }",
  )
  assert.deepEqual(mod.functions, [
    { name: "find", params: [{ name: "x", type: "Option<u64>" }], result: "Option<i32>" },
  ])
})

test("reports the location of a bad export after a valid signature", () => {
  const source = "namespace demo\npub fn good() {}\npub fn bad(n: Option<Option<str>>) {}"
  assert.throws(() => parseModule(source, "math.blood"), /math\.blood:3:15:.*Option/)
})

test("the parser checks vector depth after generic substitution", () => {
  const type = "Vec<".repeat(31) + "str" + ">".repeat(31)
  const mod = parseModule(
    "namespace sample\npub fn f(n: " + type + ") -> " + type + " { n.clone() }",
  )
  assert.equal(mod.functions[0].result, type)
  assert.throws(
    () => parseModule("namespace sample\n/// @js types=" + type + "\npub fn f<T>(n: Vec<T>) {}"),
    /31 vector/,
  )
  const typed = "Vec<".repeat(31) + "i64" + ">".repeat(31)
  assert.throws(
    () => parseModule("namespace sample\n/// @js types=" + typed + "\npub fn f<T>(n: Vec<T>) {}"),
    /31 vector/,
  )
})

test("record arrays reject invalid fields at declaration time", () => {
  for (const [source, error] of [
    ["pub struct Row { priv id: u64 }", /pub/],
    ["pub struct Row { pub values: [i32] }", /borrowed/],
    ["pub enum State { Live([u8]) }\npub struct Row { pub state: State }", /borrowed/],
    [
      "/// @js reference\npub struct JSReference { pub slot: u64 }\npub struct Row { pub data: Option<JSReference> }",
      /Option/,
    ],
  ])
    assert.throws(
      () => parseModule("namespace sample\n" + source + "\npub fn f(n: Vec<Row>) {}"),
      error,
    )
})

test("rejects unsupported or ambiguous entry points", () => {
  for (const [source, reason] of [
    ["namespace other", /namespace/],
    ["priv fn hidden() {}", /pub fn/],
    ["pub fn broken() {", /unclosed/i],
    ['pub fn broken() { "unclosed }', /unterminated/i],
    ["pub fn ok() {}\npub fn ok() {}", /duplicate.*ok/i],
    ["pub fn dup(a: str, a: i32) {}", /duplicate.*a/i],
    ["pub fn Type.method() {}", /Declare 'Type' as a public type/],
    ["pub fn f<T>(value: T) -> T { value }", /generic/i],
    ["pub fn f(n: Vec<Vec<[u8]>>) {}", /Use Vec<u8> for owned data/],
    ["pub fn f(n: " + "Vec<".repeat(32) + "u8" + ">".repeat(32) + ") {}", /31 vector/],
    ["pub fn f(n: " + "Vec<".repeat(32) + "str" + ">".repeat(32) + ") {}", /31 vector/],
    ["pub fn f(n: [str]) {}", /numeric element/],
    ["pub fn f(n: Option<std.json.Value>) {}", /Option/],
    ["pub fn f() -> [u8] { [] }", /\[u8\]/],
    ["pub fn f(n: ()) {}", /\(\)/],
    ["pub fn f(n: Option<Option<i32>>) {}", /Option/],
    ["pub fn f() -> Option<Option<Vec<u8>>> {}", /Option/],
    ["pub fn f() -> Option<[u8]> {}", /Option/],
    ["pub fn f(x: [u8]) -> Option<[u8]> {}", /Option/],
    ["pub fn f(x: Option<[u8]>) {}", /Option/],
    ["pub fn f(mut x: i32) {}", /mut/],
    ["pub fn f(move x: [u8]) {}", /move/],
    ["pub fn f(mut x: [u8] = [0]) {}", /default of 'x'/],
    ["pub fn f() needs { std.sys.Signals } {}", /cannot provide 'std\.sys\.Signals'/],
    ["pub fn f() fails { Error } {}", /fails/],
    ["pub fn then() {}", /then/],
    ["pub fn default() {}", /default/],
    ["pub fn ok(class: str) {}", /class/],
    ["pub fn 42(x: i32) {}", /name/],
  ]) {
    assert.throws(() => parseModule(`namespace demo\n${source}`), reason, source)
  }
  assert.throws(() => parseModule("pub fn f() {}"), /namespace/)
  assert.throws(() => parseModule("\n// empty"), /entry\.blood:1:1:/)
})

test("invalid records, tuple elements and fallible returns fail during declaration generation", () => {
  for (const [type, message] of [
    ["pub struct Data { priv x: i32 }", /pub/],
    ["pub struct Data { pub x: Data }", /Recursive/],
    ["pub struct Data { pub x:i32, pub x:i32 }", /duplicate/i],
    ["pub struct Data { pub x:[i32] }", /borrowed/],
    ["pub enum Data {Ok([u8])}", /borrowed/],
    ["pub enum Data {Ok(Data)}", /Recursive/],
    ["pub enum Data {Ok { n:i32, n:i32 }}", /duplicate/i],
    ["pub enum Data {Ok { n:[i32] }}", /borrowed/],
    ["pub enum Data {Ok()}", /empty parentheses/],
    ["pub enum Data {Ok {}}", /empty braces/],
  ])
    assert.throws(
      () => parseModule("namespace sample\n" + type + "\npub fn run(data: Data) {}"),
      message,
    )
  for (const result of ["Result<i32,i32>", "(i32)", "Vec<Vec<Option<[i64]>>>", "[u32]"]) {
    assert.throws(
      () => parseModule("namespace demo\npub fn run() -> " + result + " {}"),
      SyntaxError,
    )
  }
})

test("invalid property signatures and competing class members fail at the declaration", () => {
  const base =
    "namespace sample\npub struct X { priv value:i32 }\npub fn X.new() -> X { X {value:0} }\n"
  for (const body of [
    "/// @js get\npub fn read()->i32 {}",
    "/// @js get\npub fn X.read()->i32 {}",
    "/// @js get\npub fn X.read(x:X) {}",
    "/// @js get\npub fn X.read(x:X, extra:i32)->i32 {}",
    "/// @js set\npub fn X.write(mut x:X,v:i32) {}",
    "/// @js get name=n\npub fn X.read(x:X)->i32 {}\n/// @js set name=n\npub fn X.write(mut x:X, v:str) {}",
    "/// @js get name=n\npub fn X.read(x:X)->i32 {}\n/// @js set name=n\npub fn X.write(x:X, v:i32) {}",
    "/// @js get name=n\npub fn X.read(x:X)->i32 {}\n/// @js get name=n\npub fn X.more(x:X)->i32 {}",
    "/// @js get name=n\npub fn X.read(x:X)->i32 {}\npub fn X.n(x:X)->i32 {}",
  ])
    assert.throws(() => parseModule(base + body), SyntaxError)
})
