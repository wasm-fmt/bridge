# Conformance

The suite builds each Rust and TinyGo fixture once against the
[shared WIT](../wit/bridge.wit). JavaScript runs the extracted core module.
Wasmtime runs the standalone component with bindings generated from the same WIT.

| WIT world | Components | Required imports |
| --- | --- | --- |
| `plugin` | `rust.component.wasm`, `go.component.wasm` | None |
| `plugin-with-host` | `rust-host.component.wasm`, `go-host.component.wasm` | `host.format-embedded` |

Both hosts cover configuration resources, UTF-8 ranges, ordered edits,
diagnostics and bounded memory. Host-enabled guests also exercise synchronous
embedded formatting, empty replacements and recovery after a child trap.
JavaScript checks the resulting text and rejects callback cycles. Wasmtime
checks the returned WIT variants, including identical full replacements,
unchanged text and empty edit lists.

If your TinyGo distribution omits Binaryen's `wasm-opt`, put it on `PATH`
or set `WASMOPT` to the executable before building the fixtures.

```sh
mise install
npm ci --offline --ignore-scripts
npm test --workspace conformance
```

## Layout

- `guests/rust/` and `guests/go/` implement the two WIT worlds. The build
  writes both artifact pairs for each language to `artifacts/`.
- `hosts/js/` uses the public runtime and bindgen packages. Its loader shares
  compiled modules and creates a fresh instance per test. Formatter and
  embedded cases run against both guest languages. Tests for the Rust
  fixture's additional modes live in `rust.test.js`.
- `hosts/js/package.test.js` checks the paired files, generated loaders and
  independent factories.
- `hosts/wasmtime/` is a private Cargo workspace. Tests share compiled components
  and create fresh stores. Nested calls use separate stores so that a trapped
  child can be discarded independently.

## Rerun one host

Run `npm run build --workspace conformance` from the repository root after
changing the WIT or guest code. With the artifacts in place, run either host
independently. The Wasmtime command only needs Cargo, the WIT and the four
`.component.wasm` files.

```sh
node --test conformance/hosts/js/*.test.js
cargo test --locked --manifest-path conformance/hosts/wasmtime/Cargo.toml
```
