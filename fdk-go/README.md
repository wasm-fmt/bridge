# Go FDK

## Installation and support

This module builds formatter guests. Use Go **1.27.1** or newer for native
engine tests and TinyGo **0.43.0** with `-target=wasm-unknown -gc=conservative`
for Wasm. The standard Go `wasip1` target requires additional WASI imports
that the Bridge JavaScript host and component builder do not supply.

The module includes the [generated bindings](bindings_tinygo.gen.go) for both
formatter worlds. Consumers can build the guest directly with TinyGo.

Install the Go module with `go get`.

```sh
go get github.com/wasm-fmt/bridge/fdk-go@latest
```

This subdirectory module is released with the Git tag `fdk-go/vX.Y.Z`;
consumers use `@vX.Y.Z` in `go get`, without the tag's `fdk-go/` prefix.

## Export a formatter

Call `bridge.Export` once from the main package. The FDK implements the
formatter exports and manages guest allocations and configuration resources.

```go
package main

import bridge "github.com/wasm-fmt/bridge/fdk-go"

type formatter struct{}

func (formatter) Format(source []byte, filename *string) bridge.FormatResult {
    return bridge.Unchanged()
}

func init() { bridge.Export(bridge.NewEngine(formatter{})) }

func main() {}
```

Choose the engine that matches the formatter's signature. A formatter with
configuration uses `bridge.Export(bridge.NewConfigEngine[Options](formatter{}))`.

Install the component CLI for the same Bridge release as the Go module.
Compile the main package once and run the builder on the resulting core.

```sh
cargo install wasm-fmt-component --locked
mkdir -p build
tinygo build -target=wasm-unknown -gc=conservative -no-debug -o build/example.wasm .
wasm-fmt-component build build/example.wasm build/example.wasm
```

The builder detects the embedded host import and produces both
`build/example.wasm` and `build/example.component.wasm`. JS bindgen uses the
core path and includes the sibling component automatically. Other hosts can
load the standalone component. The two files contain the same formatter core.

## Formatter types

Formatters without configuration use `NewEngine` and implement `Formatter`:

```go
engine := bridge.NewEngine(formatter)

func (formatter) Format(source []byte, filename *string) bridge.FormatResult {
	path := ""
	if filename != nil {
		path = *filename
	}
	formatted, err := formatSource(source, path)
	return bridge.FromBytes(formatted, err)
}
```

Configurable formatters use `NewConfigEngine` and implement `ConfigFormatter[C]`:

```go
engine := bridge.NewConfigEngine[Options](formatter)

func (formatter) DefaultConfig() Options {
	return Options{/* formatter defaults */}
}
```

`DefaultConfig` is used only when the request omits both inline and registered
configuration. It is intentionally explicit: Bridge does not assume that Go's
zero value is the formatter's default, and it does not prescribe a config
encoding.

Range-aware formatters use `NewRangeEngine` and implement `RangeFormatter`:

```go
engine := bridge.NewRangeEngine(formatter)

func (formatter) Format(
	source []byte,
	filename *string,
	ranges []bridge.TextRange,
) bridge.FormatResult {
	if ranges == nil {
		return formatWholeFile(source)
	}
	return formatRanges(source, ranges)
}
```

Formatters supporting both configuration and ranges use
`NewConfigRangeEngine[C]` and implement `ConfigRangeFormatter[C]`.

The selected constructor declares the formatter’s capabilities.

| Constructor | Configuration | Ranges |
| --- | --- | --- |
| `NewEngine` | No | No |
| `NewRangeEngine` | No | Yes |
| `NewConfigEngine[C]` | Yes | No |
| `NewConfigRangeEngine[C]` | Yes | Yes |
| `NewHostEngine[C]` | Yes | Yes |

Sending a ranges field to an engine without range support is an error. For a
range-aware formatter, `nil` means the request omitted ranges and therefore
requests whole-file formatting. A non-nil empty slice represents an explicitly
present empty ranges list.

Input ranges use half-open UTF-8 byte offsets into the original source. The FDK
validates each range's `start <= end` relation, bounds, and UTF-8 boundaries.
It otherwise preserves the wire order and permits overlapping, repeated, and
unordered ranges.

Formatters return one of four explicit results:

- `bridge.Unchanged()`
- `bridge.FullUpdate(output)`
- `bridge.PartialUpdate(edits)`
- `bridge.FormatError(err)`

`bridge.FromBytes(output, err)` adapts the conventional `([]byte, error)`
result as a full update or error. It does not compare or normalize output;
return `bridge.Unchanged()` explicitly when appropriate. Partial edits use
UTF-8 byte offsets into the original source and must be forward ordered and
non-overlapping.

The optional filename is `nil` when the request omits the field. A non-nil
pointer to `""` represents a present-but-empty filename.

Each engine belongs to one serial, non-reentrant guest instance. The host
allocates each string and list independently. A trap invalidates the instance.
Registration eagerly decodes configuration and rejects already-live ids.
Formatter methods must treat configuration as read-only, including slices,
maps, and pointers stored inside it. Request inputs must not escape the call.

Build TinyGo guests with `-target=wasm-unknown -gc=conservative`. The target's
default `leaking` allocator never reclaims memory, so it is unsuitable for a
reusable Bridge instance. Component post-return hooks release
transient buffers for garbage collection.

## Embedded formatting

`bridge.Export(bridge.NewHostEngine[C](formatter))` binds a
`HostFormatter[C]` with config decoding/defaults
and `Format(source, filename, ranges, config, host *Host)`. It supports config
and range fields; reject non-nil ranges explicitly if the formatter does not
implement range formatting. `host.FormatEmbedded(EmbeddedRequest{Source: text,
Filename: "embedded.py", LineWidth: 80})` returns `(EmbeddedResult, error)`.
`Handled` distinguishes no replacement from a successful empty `Text`.
LineWidth zero omits the hint. The Host expires when Format returns, including
copies of the handle. DecodeConfig does not receive it.

TinyGo imports `format-embedded` for this engine.
Unused host support is removed from ordinary guest binaries. Native builds
return an unsupported-target error from this operation. Source/config and
response storage remain independent; callbacks are synchronous.

## License

Licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
