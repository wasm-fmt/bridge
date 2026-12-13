# Calling a formatter through core Wasm

[bridge.wit](bridge.wit) defines the interface and the
[formatter contract](README.md) describes its behavior. This walkthrough
shows the synchronous wasm32 Canonical ABI used by the current build with
UTF-8 strings. It describes the layout derived from the WIT.

A Component Model host loads the standalone component and lets its runtime
convert typed values. The [JS host](../host-js/src/host.js) implements those
conversions directly for the same core module. A reactor's `_initialize`
runs once before the first call. Each instance owns its own linear memory
and configuration resources.

## Input

Consider this JS request.

```js
runtime.invoke({ source: "a猫b", ranges: [{ start: 1, end: 4 }] });
```

The source occupies five bytes. The range selects the three bytes of `猫`.
For each nonempty input the JS host calls `cabi_realloc(0, 0, alignment, size)`
and writes the data at the returned byte offset. For this request it makes two
allocations. Here `s` and `r` are offsets into the guest's linear memory.

| Offset | Alignment | Bytes in hexadecimal | Meaning |
| --- | --- | --- | --- |
| `s` | 1 | `61 e7 8c ab 62` | UTF-8 source without a terminator |
| `r` | 4 | `01 00 00 00 04 00 00 00` | One pair of little-endian `u32` offsets |

The generated [TinyGo export](../fdk-go/bindings_tinygo.gen.go) for
`formatter.format` takes 12 `i32` arguments. The fields of the WIT `request`
record flatten in declaration order.

| Field | Core arguments | Example |
| --- | --- | --- |
| `source` | pointer, byte length | `s, 5` |
| `filename` | present, pointer, byte length | `0, 0, 0` |
| `config` | present, settings tag, pointer or resource representation, byte length or padding | `0, 0, 0, 0` |
| `ranges` | present, pointer, element count | `1, r, 1` |

```js
const result = wasm["wasm-fmt:bridge/formatter@0.2.0#format"](
  s, 5, 0, 0, 0, 0, 0, 0, 0, 1, r, 1,
);
```

An option tag of `0` means absent. A tag of `1` preserves a present empty
string or list even when its length is zero. For a present config, tag `0`
selects inline formatter-defined bytes. Tag `1` selects a borrowed config
from the same instance. Its representation occupies the first payload slot
and the second slot is padding. The JS host resolves the public handle before
making this call.

## Output

The single `i32` result points to a 16-byte area in guest memory for
`result<update, string>`. Read the byte at offset 0 first. On success read
the update tag at offset 4. Each payload pair contains two little-endian
`u32` values. Only read the fields of the selected case.

| Case | Tag at 0 | Tag at 4 | Payload |
| --- | --- | --- | --- |
| `ok(unchanged)` | 0 | 0 | Reuse the original source |
| `ok(full)` | 0 | 1 | UTF-8 pointer at 8, byte length at 12 |
| `ok(edits)` | 0 | 2 | List pointer at 8, edit count at 12 |
| `err` | 1 | — | UTF-8 pointer at 4, byte length at 8 |

Each edit is 16 bytes with four `u32` fields in order, `start`, `end`,
`text pointer` and `text byte length`. Apply edits to the original UTF-8 bytes
in order. An edit replacing `[1, 4)` with `""` produces `"ab"` in this example.

The JS host reads the selected payload before calling
`cabi_post_wasm-fmt:bridge/formatter@0.2.0#format(result)`, including on a
formatter diagnostic. The guest can then release its temporary storage.
Do not retain views across allocations or calls that may grow memory.
Discard the instance and its resources after a trap.
