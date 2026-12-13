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
npm install --prefix bindgen --ignore-scripts --no-save --package-lock=false ./runtime
npm test --prefix conformance
```

Generated cores and components are written to `artifacts/`.
