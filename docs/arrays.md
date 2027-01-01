# Arrays of records and typed rows

```js
const rows = [BigInt64Array.of(-1n, 2n), new BigInt64Array()]
addon.row_length(rows, 1n) // 0n
addon.row_length(rows, 2n) // null

const samples = Int16Array.of(15, 20, 29).subarray(1)
addon.readings([{ id: 23n, label: "West", samples, note: null }])
```

Each additional `Vec` adds an array dimension. For example, `Vec<Vec<Vec<f32>>>` becomes `Float32Array[][]`. A numeric row needs the corresponding typed array. Shared buffers, detached buffers, sparse arrays and inherited fields are rejected. A `Vec<u8>` result uses a Node `Buffer` or browser `Uint8Array`.

Records in arrays can contain scalar values, strings, vectors, [arrays of a fixed length](usage.md#fix-the-length-of-an-array), [maps and sets](usage.md#pass-a-map-or-a-set), tuples, enums with or without payloads, ordinary records, JSON, [typed JavaScript values](typed-values.md), [references](references.md), text wrappers and [byte views](../examples/views.blood). Use `FilePath` only for a direct argument or result. A result can also contain [instances of a class](usage.md#keep-state-in-blood). A record can also contain [its own type](usage.md#pass-a-tree). The parser rejects more than 31 levels of nested vectors, maps and sets. A `BTreeMap` or a `BTreeSet` counts as two levels.

## Binding decision

A single numeric `Vec<T>` already maps to one typed array. A second vector dimension needs a length for each row. A record also needs its field types to preserve integer precision, optional fields, and typed views. JSON numbers lose precision for 64-bit integers.

Keep the existing typed array path for a single numeric vector. Bind outer vectors to ordinary dense arrays and keep each numeric leaf as its declared typed array. Bind a vector of public records to an array of the same declared record type. An optional vector uses `null` for absence. An empty vector has length zero.

Snapshot every input before entering Blood or scheduling a worker. Read each own property once, check the scalar range and typed array kind, and copy only the bytes within the view. Reject invalid input before it can trap a Wasm instance. Return fresh arrays and objects.

The generated bridge and its host exchange a private byte slice for each composite vector. Counts are little-endian unsigned 64-bit integers. A typed row stores an element count and its bytes. A string stores a byte count and UTF-8. A record stores fields in declaration order. A nullable field starts with a presence byte. The host and bridge derive both directions from the declared type. No public wire format or new runtime dependency is required.

The `/// @js opaque` annotation makes `Vec<JSValue>` an `unknown[]`. Each element stays in the existing invocation table on the JS thread. The slice carries only its 64-bit slot. Blood can select, reorder and duplicate elements, including functions, symbols, cycles and large integers. Returning a slot from another invocation raises `ERR_BLOOD_VALUE`. Workers snapshot the array membership and retain each element by identity. This also applies to `JSValue` fields inside a record.

## Compose element types

The [events example](../examples/events.blood) accepts several shapes. A tagged enum carries just the selected variant. A nullable cell uses `null` and a present empty row has length zero.

```js
import { events, pairs, readings } from "./examples/events.blood"

events([{ tag: "Idle" }, { tag: "Batch", value: { label: "A", values: Int16Array.of(-1, 2) } }])
pairs([
  [3, "left"],
  [4, "right"],
])
readings([null, 0n, 2n ** 64n - 1n])
```

The host checks every tag and its payload before entering Blood. References resolve through the instance that created them. A disposed reference fails even inside a nested record. Text and byte wrappers keep their conversion rules. Use owned vectors for stored data.

## Verification

Compile the same [example](../examples/arrays.blood) into a Node addon and a browser Wasm package. Exercise both with ragged rows, empty arrays, nonzero offsets, the signed and unsigned 64-bit limits, and invalid inputs followed by valid calls. Verify worker snapshots and compile consumers of both declaration files. Run `pnpm build && node --test test/arrays.test.mjs test/events.test.mjs`.
