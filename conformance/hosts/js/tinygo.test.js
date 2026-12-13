import assert from "node:assert/strict";
import { test } from "node:test";
import { loadGuest } from "./guests.js";

// Bypass host validation to exercise the guest's allocation and post-return guards.
function rawGuest() {
  const { wasm } = loadGuest("go");
  const formatter = Object.keys(wasm).find((name) => name.startsWith("wasm-fmt:") && name.endsWith("#format"));
  const register = formatter.replace(/#format$/, "#register-config");
  const format = wasm[formatter];
  const empty = Array(format.length).fill(0);
  return {
    format: () => format(...empty),
    register: wasm[register],
    afterFormat: wasm["cabi_post_" + formatter],
    afterRegister: wasm["cabi_post_" + register],
  };
}

test("TinyGo accepts only the matching post-return function and address", () => {
  const a = rawGuest();
  const first = a.format();
  assert.throws(() => a.afterRegister(first), WebAssembly.RuntimeError);

  const b = rawGuest();
  const second = b.format();
  assert.throws(() => b.afterFormat(second + 4), WebAssembly.RuntimeError);
});

test("TinyGo requires one post-return before another call", () => {
  const a = rawGuest();
  a.format();
  assert.throws(a.format, WebAssembly.RuntimeError);

  const b = rawGuest();
  b.afterFormat(b.format());
  const ptr = b.format();
  b.afterFormat(ptr);
  assert.throws(() => b.afterFormat(ptr), WebAssembly.RuntimeError);
});

test("TinyGo rejects a nonempty input outside the caller's allocations", () => {
  const { register } = rawGuest();
  assert.throws(() => register(4, 1), WebAssembly.RuntimeError);
});
