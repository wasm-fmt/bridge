import assert from "node:assert/strict";
import { test } from "node:test";
import { loadGuest } from "./guests.js";

// These cases exercise the Rust fixture's optional config and edit modes.
const instance = () => loadGuest("rust-host");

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
  const { runtime, wasm: { memory } } = instance();
  const call = (onFormatEmbedded) => runtime.invoke({ source: "x", filename: "embedded", onFormatEmbedded });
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
  assert.throws(() => parent.invoke({ source: "x",
    filename: "embedded",
    onFormatEmbedded: () => child.format("x", "trap"),
  }));
  assert.throws(() => child.format("x", config), /unusable/);
  assert.equal(parent.format("x"), "x");
});
