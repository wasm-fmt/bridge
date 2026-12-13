# wasm-fmt FDK for Rust

## Installation and support

Requires Rust **1.98.1** or newer. The crate uses edition 2024.
Add the FDK from crates.io:

```sh
cargo add wasm-fmt-fdk --rename bridge
```

The FDK includes matching procedural macros and guest bindings for
`wasm-fmt:bridge@0.2.0`. Formatter authors keep their existing Rust functions.
The guest needs a `cdylib` target. The following example exports whole-file
and range formatting through one WIT operation.

```rust
use std::ops::Range;

#[bridge::config]
#[derive(Default)]
struct Options {
    uppercase: bool,
}

impl bridge::Config for Options {
    fn decode(bytes: &[u8]) -> bridge::Result<Self> {
        // The formatter owns this encoding. Bridge does not assume serde,
        // JSON, or any other configuration representation.
        Ok(Self {
            uppercase: bytes == b"uppercase",
        })
    }
}

#[bridge::formatter]
fn format(source: &str, config: &Options) -> String {
    if config.uppercase {
        source.to_uppercase()
    } else {
        source.to_owned()
    }
}

#[bridge::formatter]
fn format_range(
    source: &str,
    ranges: &[Range<u32>],
    config: &Options,
) -> bridge::Result<String> {
    let _ = (ranges, config);
    Ok(source.to_owned())
}
```

## Endpoints and configurations

The WIT world exports one `format` operation. The FDK routes whole-file calls
to `format`. If the same module declares `format_range`, it receives all
requests with ranges, including an empty list. Otherwise, `format` can
accept `ranges: Option<&[Range<u32>]>` itself. An endpoint with no `ranges`
parameter rejects range requests. The macro accepts only `format` and
`format_range`.

Both functions use the same concrete configuration type. Annotate a custom
type with `#[bridge::config]` and implement `bridge::Config` to decode the
formatter's own bytes. It may live in a separate module. The FDK infers
built-in types `()`, `String`, `Vec<u8>` and configuration-free endpoints from
function signatures.

Use `config: &Options` when a missing config should supply
`Options::default()`. Use `config: Option<&Options>` when the endpoint needs to
distinguish an absent field from a present config; present empty bytes still
call `Options::decode(&[])`. Only the first form requires `Options: Default`.

A registered configuration resource owns its decoded value and borrows it for
each call. Invalid bytes produce a diagnostic at registration. The host drops
the resource when finished. No `Clone` implementation is required. Calls are
synchronous, serial, and non-reentrant. Discard the instance after a trap.

## Build and package

Install the component CLI for the same Bridge release as the FDK. Compile
the formatter once and run the builder on the optimized core.

```sh
cargo install wasm-fmt-component --locked
cargo build --release --target wasm32-unknown-unknown
mkdir -p build
wasm-fmt-component build target/wasm32-unknown-unknown/release/example.wasm build/example.wasm
```

The FDK always emits a Canonical ABI core. The builder validates the shared
world and writes both `build/example.wasm` and `build/example.component.wasm`.
The former is the module embedded in the latter. JS bindgen takes the core
path and picks up the component alongside it. A Component Model host loads
only the standalone component.

Rebuild the formatter and regenerate its JS bindings together when the WIT
interface changes.

## Embedded formatting

Enable the `host-formatting` feature and add `host: &bridge::Host<'_>` to a
formatter's parameters. It is supplied after input/config decoding and must not
escape that invocation. `host.format_embedded(bridge::EmbeddedRequest {
source, filename: "embedded.py", line_width: None })` returns
`Result<Option<String>, String>`: None means no replacement, while Some("")
is a successful empty replacement. Configuration decoders do not receive host
access. The builder detects the embedded host import automatically.
Native calls return an unsupported-target error. For native formatter tests,
inject a closure into the formatter's internal implementation.

## License

Licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
