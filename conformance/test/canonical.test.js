import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { generateBindings } from "../../bindgen/src/index.js";
import { createBridgeHost } from "../../runtime/src/canonical.js";

const artifact = (name) => fileURLToPath(new URL("../artifacts/" + name, import.meta.url));
const core = await readFile(artifact("rust-host.wasm"));
const module = new WebAssembly.Module(core);

function instance() {
  const host = createBridgeHost();
  const { exports } = new WebAssembly.Instance(module, host.imports);
  const runtime = host.createRuntime(exports, {
    encodeConfig: (value) => typeof value === "string" ? new TextEncoder().encode(value) : value,
  });
  return { runtime, memory: exports.memory };
}

test("core modules expose only the selected WIT formatter interface", async () => {
  for (const [name, hasHost] of [
    ["rust-host", true],
    ["rust", false],
    ["go", false],
    ["go-host", true],
  ]) {
    const bytes = await readFile(artifact(name + ".wasm"));
    const component = await readFile(artifact(name + ".component.wasm"));
    const core = new WebAssembly.Module(bytes);
    const imports = WebAssembly.Module.imports(core);
    const exports = WebAssembly.Module.exports(core);
    assert.ok(component.indexOf(bytes) > 0);
    assert.ok(exports.some(({ name }) => name === "wasm-fmt:bridge/formatter@0.2.0#format"));
    assert.ok(exports.every(({ name }) => !name.startsWith("wasm_fmt_")));
    assert.deepEqual(
      imports.filter(({ module }) => !module.startsWith("[export]")),
      hasHost ? [{ module: "wasm-fmt:bridge/host@0.2.0", name: "format-embedded", kind: "function" }] : [],
    );
  }
});

test("optional config distinguishes absence from empty inline and registered bytes", () => {
  const { runtime } = instance();
  assert.equal(runtime.format("x", "has-config"), "false");
  assert.equal(runtime.format("x", "has-config", ""), "true");
  const config = runtime.createConfig("");
  assert.equal(runtime.format("x", "has-config", config), "true");
  runtime.releaseConfig(config);
});

test("invalid edits return diagnostics and the instance remains usable", () => {
  const { runtime } = instance();
  assert.throws(() => runtime.format("猫", "invalid-edit"), /partial edit 0.*UTF-8/);
  assert.throws(() => runtime.formatRanges("abcd", [
    { start: 0, end: 2 }, { start: 1, end: 4 },
  ]), /partial edit 1 overlaps/);
  assert.equal(runtime.format("ok"), "ok");
});

test("canonical config resources are borrowed, local to one instance and released once", () => {
  const { runtime: a } = instance();
  const { runtime: b } = instance();
  const config = a.createConfig("前缀");
  assert.equal(a.format("x", config), "前缀x");
  assert.throws(() => b.format("x", config), /unknown or released/);
  assert.throws(() => a.format("x", "error", config), /guest error/);
  assert.throws(() => a.createConfig(Uint8Array.of(255)), /utf-8/);
  assert.equal(a.format("x", config), "前缀x");
  a.releaseConfig(config);
  a.releaseConfig(config);
  assert.throws(() => a.format("x", config), /released/);
  assert.equal(a.format("x", undefined, "inline"), "inlinex");
});

test("absent and empty ranges are distinct, edits use original UTF-8 offsets", () => {
  const { runtime } = instance();
  const handle = runtime.createConfig("猫");
  const text = "a😀b";
  assert.equal(runtime.format(text, handle), "猫a😀b");
  assert.equal(runtime.formatRanges(text, [], handle), text);
  assert.throws(() => runtime.formatRanges(text, [{ start: 2, end: 5 }]), /UTF-8/);
  assert.throws(() => runtime.format("\ud800"), /UTF-16/);
  assert.equal(runtime.formatRanges(text, [
    { start: 1, end: 5 }, { start: 6, end: 6 },
  ], handle), "a猫b猫");
  runtime.releaseConfig(handle);
});

test("synchronous callbacks recover from user errors and release large replies", () => {
  const { runtime, memory } = instance();
  const call = (onFormatEmbedded) => runtime.invoke("format", "x", { filename: "embedded", onFormatEmbedded });
  assert.equal(call(), "x");
  assert.equal(call(() => ""), "");
  assert.equal(call(({ source, filename, lineWidth }) => {
    assert.deepEqual([source, filename, lineWidth], ["x", "embedded.py", 60]);
    return "\ufeff猫";
  }), "\ufeff猫");
  assert.throws(() => call(() => call()), /reentrant/);
  assert.throws(() => call(async () => "x"), /synchronous/);
  const text = "猫".repeat(100_000);
  const large = () => text;
  for (let i = 0; i < 10; ++i) assert.equal(call(large), text);
  const size = memory.buffer.byteLength;
  for (let i = 0; i < 10; ++i) assert.equal(call(large), text);
  assert.equal(memory.buffer.byteLength, size);
});

test("a trap retires only the failing instance", () => {
  const { runtime: parent } = instance();
  const { runtime: child } = instance();
  const config = child.createConfig("a");
  assert.throws(() => parent.invoke("format", "x", {
    filename: "embedded",
    onFormatEmbedded: () => child.format("x", "trap"),
  }));
  assert.throws(() => child.format("x", config), /unusable/);
  assert.equal(parent.format("x"), "x");
});

test("bindgen checks a pair before cleaning, and bundles a standalone JS host", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bridge-canonical-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "adapter.mjs"), `export default {
    create(wasm, host) {
      const runtime = host.createRuntime(wasm);
      return { format: runtime.format };
    },
  };`);
  await writeFile(join(root, "api.d.ts"), "export declare function format(input: string): string;");
  const config = {
    name: "test-formatter",
    adapter: "adapter.mjs",
    types: { main: "api.d.ts" },
    wasm: "formatter.wasm",
    bundleRuntime: true,
    clean: true,
  };
  const sibling = join(root, "formatter.component.wasm");
  const expected = await readFile(artifact("rust-host.component.wasm"));
  await writeFile(join(root, config.wasm), core);
  await assert.rejects(generateBindings(config, { baseDir: root }), /formatter\.component\.wasm/);
  await writeFile(sibling, expected);
  const { outDir, hostImports } = await generateBindings(config, { baseDir: root });
  assert.equal(hostImports, true);
  const output = (name) => join(outDir, "test-formatter" + name);
  const component = await readFile(output(".component.wasm"));
  assert.deepEqual(component, expected);
  // Alter one byte in the nested core without changing the component header.
  const offset = component.indexOf(core);
  assert.ok(offset > 0);
  component[offset + core.length - 1] ^= 1;
  await writeFile(sibling, component);
  await assert.rejects(generateBindings(config, { baseDir: root }), /byte-identical/);
  await writeFile(sibling, core);
  await assert.rejects(generateBindings(config, { baseDir: root }), /component header/);
  assert.deepEqual(await readFile(output(".component.wasm")), expected);

  // Only packaging needs both files. Neither JS entry loads the component.
  await rm(output(".component.wasm"));
  const { createFormatter } = await import(pathToFileURL(output("-factory.js")));
  assert.equal(createFormatter(module).format("test"), "test");
  const { format } = await import(pathToFileURL(output("-node.js")));
  assert.equal(format("test"), "test");
});
