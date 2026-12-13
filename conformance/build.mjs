import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const directory = dirname(fileURLToPath(import.meta.url));
const root = resolve(directory, "..");
const artifacts = resolve(directory, "artifacts");
const target = "wasm32-unknown-unknown";
const rust = resolve(root, "target", target, "release", "bridge_conformance_rust.wasm");

mkdirSync(artifacts, { recursive: true });
for (const host of [false, true]) {
  const suffix = host ? "-host.wasm" : ".wasm";
  run("cargo", [
    "build", "--locked", "--release", "--target", target, "-p", "bridge-conformance-rust",
    ...(host ? ["--features", "host-formatting"] : []),
  ]);
  buildPair(rust, resolve(artifacts, "rust" + suffix));

  const go = resolve(artifacts, "go" + suffix);
  run("mise", [
    "exec", "--", "tinygo", "build", "-o", go,
    "-target=wasm-unknown", "-gc=conservative", "-no-debug",
    ...(host ? ["-tags=bridge_host"] : []), ".",
  ], resolve(directory, "guests/go"));
  buildPair(go, go);
}

function buildPair(source, output) {
  run("cargo", [
    "run", "--locked", "-p", "wasm-fmt-component", "--", "build", source, output,
  ]);
}

function run(command, args, cwd = root) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}
