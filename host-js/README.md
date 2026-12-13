# JavaScript host (`@wasm-fmt/runtime`)

## Installation and support

Use Node.js **26.10.0** or newer for Node applications.

```sh
npm install @wasm-fmt/runtime
```

The JavaScript host uses the wasm32 Canonical ABI defined by the
[formatter WIT](../wit/bridge.wit). It instantiates the core Wasm file.
Component hosts can load the matching standalone component separately.

## Calling a formatter

Generated packages already create the host and run the initializer. For a
direct call, attach one host to each instance. The formatter chooses how to
encode configuration. This example assumes UTF-8 JSON.

```js
import { createBridgeHost } from "@wasm-fmt/runtime";

const host = createBridgeHost();
const module = await WebAssembly.compile(bytes);
const { exports } = new WebAssembly.Instance(module, host.imports);
exports._initialize?.();
const runtime = host.createRuntime(exports, {
  encodeConfig: (value) => new TextEncoder().encode(JSON.stringify(value)),
});

const handle = runtime.createConfig(options);
try {
  const output = runtime.invoke({ source, filename, config: handle, ranges });
  console.log(output);
} finally {
  runtime.releaseConfig(handle);
}
```

`invoke` takes a single request. The optional `onFormatEmbedded` callback
belongs to this call and stays on the host. The other fields match the WIT
request. Use `format(source, filename?, config?)` for whole files or
`formatRanges(source, ranges, filename?, config?)` to pass ranges directly.
With either helper you can supply an options object or handle in place of
the filename.

Ranges use half-open UTF-8 byte offsets. Omitted ranges select the whole file.
An empty list explicitly requests zero ranges. The runtime validates the
boundaries before calling Wasm and applies ordered edits to the original
source. It preserves the distinction between no replacement and an empty
replacement in embedded calls.

## Configuration and lifetime

The adapter's `encodeConfig` returns a `Uint8Array`. Inline bytes are passed
on each call. `createConfig` registers bytes once and returns an instance-local
symbol. Borrow it in subsequent requests and drop it with `releaseConfig`
when finished. Adapters can brand the handle in their public declarations.

```ts
import type { ConfigHandle as BridgeConfigHandle } from "@wasm-fmt/runtime";
export type ConfigHandle = BridgeConfigHandle<"example">;
```

Calls are synchronous and non-reentrant. A formatter diagnostic leaves the
instance usable. After a trap or invalid guest result discard that instance
and its handles. Use the generated `/factory` entry to create a replacement.

## Composing formatters

`createFormatterContext()` composes independently initialized packages. Each
registration supplies extensions (without a leading dot), exact file names, or
both, plus a synchronous function returning the formatted text. Matching is
case-insensitive; exact file names take precedence over extensions. Duplicate
registrations are rejected. Configuration stays in each registration's closure.

```js
import { createFormatterContext } from "@wasm-fmt/runtime";
import * as markdown from "@wasm-fmt/markdown";
import * as python from "@wasm-fmt/ruff_fmt";
import * as go from "@wasm-fmt/gofmt";

const context = createFormatterContext();
context.addFormatter({
  extensions: ["md", "markdown"],
  format: ({ source, onFormatEmbedded }) =>
    markdown.format(source, undefined, { onFormatEmbedded }),
});
context.addFormatter({
  extensions: ["py", "pyi"],
  format: ({ source, filename, lineWidth }) =>
    python.format(source, filename, lineWidth === undefined ? {} : { line_width: lineWidth }),
});
context.addFormatter({
  extensions: ["go"],
  format: ({ source }) => go.format(source),
});
const formatted = context.format({ filename: "README.md", source: document });
```

Initialize Web/Vite packages before registering/calling them. The context
supplies `onFormatEmbedded` automatically to registered functions; the
embedding formatter's adapter forwards it into its runtime invocation. Embedded
requests with no matching registration are skipped. Top-level requests without
a matching formatter throw. Cyclic dispatch and registration during formatting
are errors. Contexts and instance state are independent; callbacks are not
stored in a global registry. Direct package calls remain available.

For direct embedded formatting, pass `onFormatEmbedded` in `runtime.invoke`'s
options (Markdown exposes it as a separate third argument). It receives
`{source, filename, lineWidth?}` and returns a string, undefined to skip, or
throws. Promises are not supported. The handler applies any width hint to the
target formatter's options; context does not merge opaque configs or reinterpret
config handles.

## License

Licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
