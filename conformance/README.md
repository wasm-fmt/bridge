# Conformance

The suite builds the Rust and TinyGo guests against the [shared WIT](../wit/bridge.wit).
Each language exercises both worlds. The component builder verifies the world
and extracts the matching core for the JavaScript host.

The same requests cover configuration resources, UTF-8 ranges, ordered edits,
diagnostics and bounded memory. Host-enabled guests also exercise synchronous
embedded formatting, empty replacements, cycles and recovery after traps.
Package checks cover the paired artifacts and independent JS factories.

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

Run `npm run build --workspace conformance` to rebuild the fixtures once.
Then use `node --test conformance/hosts/js/*.test.js` to rerun the JS host
checks without invoking either compiler.
