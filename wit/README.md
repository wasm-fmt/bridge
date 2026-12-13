# wasm-fmt WIT

[bridge.wit](bridge.wit) defines the versioned interface shared by formatters
and their hosts. The package ID is `wasm-fmt:bridge@0.2.0`. Its version changes
when the interface changes, independently of Cargo and npm package releases.

Use `plugin` for standalone formatters and `plugin-with-host` for formatters
that can call `host.format-embedded`. Both worlds export the same `formatter`
interface. Hosts can generate bindings once per supported interface version
and reuse them across formatters. Each component is self-contained apart from
its declared imports.

The [Canonical ABI walkthrough](canonical-abi.md) traces one request from
its WIT record to core Wasm arguments and back to a typed result.

## Contract

- Treat configuration as formatter-defined bytes. Missing configuration and
  present empty bytes are distinct. Registration decodes eagerly. The returned
  resource belongs to that instance. Borrow it for calls and drop it when done.
- Use half-open UTF-8 byte offsets in the original source. Both endpoints must
  be character boundaries. Omitted ranges select the whole file. A present
  empty list is a range request. Preserve order and duplicates on input.
- Preserve the selected update variant. Apply ordered, non-overlapping edits
  against the original source. Keep insertion order at equal offsets. A full
  replacement may equal the source, and an empty edit list is valid.
- Run calls serially. Embedded formatting is synchronous and requires a
  nonempty virtual filename. A supplied line width must be positive. A host
  may decline with `ok(none)` or replace with an empty string via `ok(some(""))`.
  Use a different instance for nested calls.
- A formatter diagnostic is a recoverable `err(string)`. Discard the instance
  and its live resources after a trap.

## Distribution

The Rust crate contains the WIT file and exposes its text as
`wasm_fmt_wit::SOURCE`. The Rust FDK brings in the generated guest bindings.
A host using another language can take the WIT directly from the repository
or the crate archive. No per-formatter WIT package is required.

Licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
