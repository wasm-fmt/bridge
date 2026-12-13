# wasm-fmt Bridge

Bridge provides a shared WebAssembly ABI, formatter development kits, and a
JavaScript host runtime for code formatters.

It supports whole-file, range, and synchronous embedded-language formatting.
Formatter configuration stays opaque to the ABI: each formatter defines its own
encoding and decoding. Package versions are independent of the **Bridge ABI v1**
wire version.

## Packages

| Package | Purpose |
| --- | --- |
| [wasm-fmt-wit](wit/README.md) | Shared WIT for all formatter guests and hosts |
| [wasm-fmt-component](component/README.md) | C guest bindings and paired core and Component Model artifacts |
| [wasm-fmt-fdk](fdk-rust/README.md) | Rust formatter development kit, including procedural macros |
| [Go FDK](fdk-go/README.md) | Go formatter development kit for TinyGo Wasm guests |
| [@wasm-fmt/runtime](runtime/README.md) | JavaScript host runtime and formatter composition |
| [@wasm-fmt/bindgen](bindgen/README.md) | JavaScript bindings generator for compiled formatters |

See each package's README for installation, usage, and supported toolchains.
The [ABI v1 specification](spec/v1.md) covers the existing TLV guests.
The Rust and Go FDKs target the [shared WIT](wit/bridge.wit). Rebuild guests
with the [component builder](component/README.md) before generating JS bindings.
JavaScript consumes the core module directly. Wasmtime and other Component
Model hosts can load the corresponding standalone component.

## Development

```sh
mise run check
mise run test
mise run package:check
```

See [RELEASING.md](RELEASING.md) for version management and publishing, and
[CHANGELOG.md](CHANGELOG.md) for release history.

## License

Licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
