# wasm-fmt Bridge

Bridge provides a shared WebAssembly ABI, formatter development kits, and a
JavaScript host runtime for code formatters.

It supports whole-file, range, and synchronous embedded-language formatting.
Each formatter defines how to encode and decode its configuration bytes.
The [shared WIT](wit/bridge.wit) defines the types and operations for all
formatters. Its version is independent of the package release versions.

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

## One formatter, two artifacts

Build the guest with the Rust or Go FDK, or with the generated C bindings.
The [component builder](component/README.md) produces a
standalone `.component.wasm` for Component Model hosts such as Wasmtime and
extracts its core `.wasm` for direct use by the JavaScript bindings. Bindgen
validates and packages the pair. Each host loads only its own artifact.

Read the [contract](wit/README.md) for formatter behavior and the
[Canonical ABI walkthrough](wit/canonical-abi.md) for how strings, ranges and
results cross the core Wasm boundary.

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
