# wasm-fmt Bridge

Bridge provides a shared WebAssembly ABI, formatter development kits, and a
JavaScript host runtime for code formatters.

It supports whole-file, range, and synchronous embedded-language formatting.
Each formatter defines how to encode and decode its configuration bytes.
The [shared WIT](wit/bridge.wit) defines the types and operations for all
formatters. Its version is independent of the package release versions.

## Repository layout

| Directory | Package or entry point | Responsibility |
| --- | --- | --- |
| [`wit/`](wit/README.md) | `wasm-fmt-wit` | Shared types, worlds and behavior |
| [`fdk-rust/`](fdk-rust/README.md) | `wasm-fmt-fdk` and [`wasm-fmt-fdk-macros`](fdk-rust/macros/README.md) | Rust formatter implementation |
| [`fdk-go/`](fdk-go/README.md) | `github.com/wasm-fmt/bridge/fdk-go` | TinyGo formatter implementation |
| [`component/`](component/README.md) | `wasm-fmt-component` | Guest bindings for C and TinyGo, paired Wasm artifacts |
| [`host-js/`](host-js/README.md) | `@wasm-fmt/runtime` | Core Wasm execution and formatter composition |
| [`bindgen/`](bindgen/README.md) | `@wasm-fmt/bindgen` | JavaScript entry points and TypeScript declarations |
| [`conformance/`](conformance/README.md) | `npm test --workspace conformance` | Rust and TinyGo fixtures for JavaScript and Wasmtime |
| [`scripts/`](scripts/version.mjs) | `mise run version:check` | Coordinated package versions |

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

The root Cargo workspace builds the Rust FDK, WIT bindings, component builder
and Rust test guest. Run `cargo test --locked --workspace` for their tests or
`go test -C fdk-go ./...` for the Go FDK. The [Wasmtime tests](conformance/README.md)
use a separate Cargo workspace to keep the runtime out of the FDK build.

After editing [bridge.wit](wit/bridge.wit), run `mise run generate:go` and
include the generated TinyGo guest bindings with the change. `mise run check`
verifies that the checked-in file matches the contract.

The private npm workspace links the JS host, bindgen and conformance suite
locally. Run `npm ci --offline --ignore-scripts` from the repository root to
use `node_modules/.bin/wasm-fmt-bindgen` from this checkout. The Rust and Go
FDKs and the component builder do not need the npm workspace.

To check the full repository, including [both WIT worlds](conformance/README.md),
run the following from the checkout root.

```sh
mise run check
mise run test
mise run package:check
```

See [RELEASING.md](RELEASING.md) for version management and publishing, and
[CHANGELOG.md](CHANGELOG.md) for release history.

## License

Licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
