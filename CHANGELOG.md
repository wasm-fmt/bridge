# Changelog

## Unreleased

- **Breaking change.** Bindgen no longer bundles the JavaScript runtime.
  Remove `bundleRuntime` from the bindings config and add `@wasm-fmt/runtime`
  to the formatter package's `dependencies`. When loading the Web entry
  directly in a browser, use an import map to resolve `@wasm-fmt/runtime`.

## 0.2.1 - 2026-12-14

**Breaking change.** The shared `wasm-fmt:bridge@0.2.0` interface replaces the
TLV protocol. The new `wasm-fmt-wit` crate ships the WIT definitions and Rust
guest bindings. Rebuild guests with the matching FDK and regenerate their
JavaScript bindings.

- In Rust, remove explicit `bridge::guest!` declarations. The FDK infers the
  guest from the formatter and configuration attributes. It routes whole-file
  and range requests through one WIT operation.
- In Go, call `bridge.Export` once to bind the formatter engine. The FDK ships
  generated TinyGo bindings for both standalone formatters and those that
  call the host for embedded formatting.
- The new `wasm-fmt-component` CLI builds a standalone `.component.wasm` for
  hosts such as Wasmtime and extracts the matching core `.wasm` for JavaScript.
  Bindgen now requires both files, verifies that they match and packages them
  together. The CLI also generates C and TinyGo bindings.
- In JavaScript, use `createBridgeHost()` from `@wasm-fmt/runtime` to create
  one host per instance. Replace `createBridgeRuntime(wasm, options)` with
  `host.createRuntime(wasm, options)` and pass a single request object to
  `runtime.invoke`.
- Bindgen accepts hyphenated formatter names such as `clang-format`.
  The result of `generateBindings()` no longer includes an `endpoints` list.
- The Web loader reports HTTP failures before compiling Wasm. Generated Web
  and Vite declarations now resolve their TypeScript imports correctly.

## 0.1.0 - 2026-10-10

- Removed the Node.js `engines` constraint from `@wasm-fmt/runtime`.
  `@wasm-fmt/bindgen` still requires Node.js 26.10.0 or newer.
- Updated the development toolchains to Rust 1.99.0, Go 1.27.2, TinyGo 0.43.0
  and Node.js 26.11.1.

## 0.0.1 - 2026-09-29

- Declare Clippy in the Rust toolchain components so checks also run on fresh
  CI runners.
- Correct the published Rust/npm package status and document Go module
  installation and tag naming.

## 0.0.0 - 2026-09-28

Initial publication of the Rust FDK, macros, JavaScript runtime, and bindgen.
The Go FDK source is included in the repository, but no Go module version tag
was published for this release.

Bridge ABI v1 functionality:

- Rust FDK and procedural macros with typed, borrowed registered configurations.
- Go FDK for TinyGo Wasm guests with explicit configuration and range capabilities.
- JavaScript runtime for whole-file and range formatting, configuration handles,
  and unchanged, full-update, partial-update, and error responses.
- Build-time generation of Node, ESM, bundler, Web, and Vite entry points around
  formatter-owned adapters, plus independent instance factories for recovery.
- Exact ABI import/export signature checks and collision-free public JS exports.
- Unsigned Wasm pointer handling across the full wasm32 address range.
- Optional synchronous embedded-formatting imports, call-scoped Rust/Go host
  access, and a JavaScript formatter context for filename-based dispatch.
- Cross-language tests for wire contracts, ownership, and repeated instance use.

Guests use zero imports or the restricted embedded host group, unshared wasm32
memory, one host owner, synchronous
non-reentrant calls, and single-use input allocations. Traps and malformed ABI
responses retire the instance. Registered configuration is validated eagerly;
live ids cannot be overwritten. Formatter metadata remains outside ABI v1.

Supported baselines: Rust 1.98.1, Go 1.27.1, TinyGo 0.42.0, and Node.js 26.10.0.
Go Wasm builds require conservative GC. Browser/Bun/Deno versions have not yet
been qualified. All packages are licensed under MIT OR Apache-2.0.
