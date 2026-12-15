import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { generateBindings } from "@wasm-fmt/bindgen";
import { artifact, guests } from "./guests.js";

test("core modules expose only the selected WIT formatter interface", async () => {
  const variants = guests.flatMap((name) => [[name, false], [name + "-host", true]]);
  for (const [name, hasHost] of variants) {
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

async function createPackage(t) {
  const root = await mkdtemp(join(tmpdir(), "bridge-package-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "node_modules/@wasm-fmt"), { recursive: true });
  const runtime = fileURLToPath(new URL("../", import.meta.resolve("@wasm-fmt/runtime")));
  await symlink(runtime, join(root, "node_modules/@wasm-fmt/runtime"), "junction");
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  return root;
}

test("bindgen checks a pair before cleaning and uses the external JS host", async (t) => {
  const root = await createPackage(t);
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
    clean: true,
  };
  const sibling = join(root, "formatter.component.wasm");
  const core = await readFile(artifact("rust-host.wasm"));
  const module = new WebAssembly.Module(core);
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

for (const name of guests) {
  test(`${name} generated factories isolate configs and recover from a trapped instance`, async (t) => {
    const root = await createPackage(t);
    await writeFile(join(root, "api.d.ts"), "export declare function format(source: string, config?: symbol): string; export declare function createConfig(value: string): symbol;");
    await writeFile(join(root, "adapter.js"), `export default {
      create(wasm, host) {
        const runtime = host.createRuntime(wasm, { encodeConfig: value => new TextEncoder().encode(value) });
        return {
          format: (source, config) => runtime.invoke({ source, filename: "embedded", config }),
          createConfig: value => runtime.createConfig(value),
        };
      }
    };`);
    const wasm = artifact(name + "-host.wasm");
    await generateBindings({ name: "fixture", wasm, adapter: "adapter.js", types: { main: "api.d.ts" }, targets: ["node"] }, { baseDir: root });
    const { createFormatter } = await import(pathToFileURL(join(root, "pkg/fixture_factory.js")));
    const bytes = await readFile(wasm);
    const module = new WebAssembly.Module(bytes);
    const first = createFormatter(module);
    const second = createFormatter(bytes);
    const handle = first.createConfig("prefix");
    assert.equal(first.format("first", handle), "first");
    assert.throws(() => second.format("foreign", handle), /unknown or released config handle/);
    assert.throws(() => first.format("__trap"), WebAssembly.RuntimeError);
    assert.throws(() => first.format("after"), /unusable/);
    assert.equal(second.format("unaffected"), "unaffected");
    const replacement = createFormatter(module);
    assert.equal(replacement.format("recovered"), "recovered");
  });
}
