# wasm-fmt FDK macros

## Installation and support

Requires Rust **1.98.1** or newer. Formatter authors should use
`wasm-fmt-fdk`, which selects the
matching macro version. The generated private FDK interface is not a
separately supported public API.

`#[bridge::formatter]` validates the `format` and `format_range` signatures
and generates typed calls into the FDK. `#[bridge::config]` marks a concrete
configuration type for both endpoints.

## License

Licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
