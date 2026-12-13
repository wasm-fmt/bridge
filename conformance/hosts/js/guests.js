import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createBridgeHost } from "@wasm-fmt/runtime";

export const guests = ["rust", "go"];

export function artifact(file) {
  return fileURLToPath(new URL("../../artifacts/" + file, import.meta.url));
}

const encoder = new TextEncoder();
const modules = new Map();

function encodeConfig(config) {
  if (config instanceof Uint8Array) return config;
  if (typeof config !== "string") throw new TypeError("conformance config must be a string or Uint8Array");
  return encoder.encode(config);
}

// Share compiled code only. Every test owns its memory, handles and callbacks.
export function loadGuest(name) {
  if (!modules.has(name)) {
    modules.set(name, new WebAssembly.Module(readFileSync(artifact(name + ".wasm"))));
  }
  const host = createBridgeHost();
  const { exports: wasm } = new WebAssembly.Instance(modules.get(name), host.imports);
  wasm._initialize?.();
  return { wasm, runtime: host.createRuntime(wasm, { encodeConfig }) };
}
