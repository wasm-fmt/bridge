# Conformance

The Rust guest exercises both worlds of the [shared WIT](../wit/bridge.wit).
The JavaScript host loads the core extracted from each component. The Go
guest still exercises the v1 host and its wire format.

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
