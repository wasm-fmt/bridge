# wasm-fmt components

[bridge.wit](../wit/bridge.wit) defines the formatter contract once. Each formatter
implements the synchronous wasm32 Canonical ABI. The JS host calls the core
directly. A Component Model host loads a standalone component containing precisely
that core. Each host creates its own instance and owns its configuration resources.

The `plugin` world has no imports. Use `plugin-with-host` for formatters
that synchronously call the host to format embedded languages. Hosts may skip
an embedded request by returning `Ok(None)`. A formatter's configuration bytes
remain opaque to Bridge.

## Install

Install the CLI version that matches the guest's Bridge release. The binary
includes the WIT contract and runs without a Bridge checkout.

```sh
cargo install wasm-fmt-component --version 0.2.0 --locked
```

To build from a local Bridge checkout, run `cargo install --path component --locked`
at its root.

## Build a pair

For C and C++ guests, the C generator writes `plugin.h`, `plugin.c` and
`plugin_component_type.o`. Compile and link those files with
your formatter. Append `--with-host` to `c-bindings` for embedded formatting.
The [Rust FDK](../fdk-rust/README.md) and [Go FDK](../fdk-go/README.md)
let guests skip C generation.

```sh
wasm-fmt-component c-bindings build/bridge
# After compiling and optimizing the guest
wasm-fmt-component build build/formatter.raw.wasm build/formatter.wasm
```

The builder selects the world from the core's actual imports. It uses the
module's WIT metadata when present and attaches the selected world when an
optimizer removed it. It validates the component and checks the world, then
extracts `formatter.wasm` from `formatter.component.wasm`. Run optimizers before
this step to keep the two binaries paired. The build command needs no Node
installation or JS descriptor. A reactor's `_initialize` runs on
component instantiation and the JS bindings invoke it when loading the core.

The input must expose the canonical functions generated for this WIT. Existing
v1 TLV guests continue to work with the v1 runtime and need new guest bindings
before they can be packaged as components.

## Regenerate the TinyGo guest bindings

Run `mise run generate:go` from the Bridge root after changing the WIT. The
[Go FDK](../fdk-go/README.md) ships the generated file. Both worlds use the
same exports. TinyGo removes the host import from guests that never call it.

```sh
cargo run --locked -p wasm-fmt-component -- tinygo-bindings fdk-go
cargo run --locked -p wasm-fmt-component -- tinygo-bindings fdk-go --check
```

The [generator](src/tinygo/mod.rs) uses `wit-bindgen-core` to derive symbols,
flattened parameters, memory layouts and conversions for synchronous wasm32.
It runs `gofmt` on the result. `--check` compares the output without writing it.
The builder's `build` command runs independently of `gofmt`.

The [emitter](src/tinygo/emit.rs) maps WIT operations and cases to the Go
formatter API. New operations or value kinds can require a new mapping.
Allocation tracking, configuration ownership and callback lifetimes stay in
the Go FDK.

## Consume with Wasmtime

Copy the shared WIT into the host project's `wit/` directory once. The example
uses Wasmtime 36 with the component model enabled. Only the component file is
needed at runtime. No JavaScript runtime or second core file is required.

```rust
use wasmtime::{Engine, Store, component::{Component, Linker}};
wasmtime::component::bindgen!({ world: "plugin", path: "wit" });
use exports::wasm_fmt::bridge::formatter::{Request, Update};

fn main() -> wasmtime::Result<()> {
    let engine = Engine::default();
    let component = Component::from_file(&engine, "clang-format.component.wasm")?;
    let mut store = Store::new(&engine, ());
    let plugin = Plugin::instantiate(&mut store, &component, &Linker::new(&engine))?;
    let request = Request {
        source: "int x=1;".into(),
        filename: Some("main.cc".into()),
        config: None,
        ranges: None,
    };
    let reply = plugin.wasm_fmt_bridge_formatter().call_format(&mut store, &request)?;
    assert!(matches!(reply, Ok(Update::Full(s)) if s == "int x = 1;"));
    Ok(())
}
```

The inner result represents a formatter diagnostic. The outer result covers
host failures, including traps. Discard a trapped instance and its handles.
For repeated calls, register bytes with `call_register_config` and pass
`Settings::Registered(handle)`. Release the resource with
`handle.resource_drop(&mut store)` when finished. Byte ranges refer to the
original UTF-8 source. Apply edits in order against that same source.

## License

Licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
