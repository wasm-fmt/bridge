import assert from "node:assert/strict";
import { test } from "node:test";
import { createFormatterContext } from "@wasm-fmt/runtime";
import { guests, loadGuest } from "./guests.js";

function load(name) {
  const { wasm, runtime } = loadGuest(name + "-host");
  const invoke = (source, onFormatEmbedded, config) =>
    runtime.invoke({ source, filename: "embedded", onFormatEmbedded, config });
  return { runtime, wasm, invoke };
}

for (const name of guests) {
  test(`${name} host transfer preserves UTF-8, skip, empty results and configuration`, () => {
    const { invoke, runtime } = load(name);
    const handle = runtime.createConfig("prefix");
    let seen;
    assert.equal(
      invoke("猫😀", (request) => {
        seen = request;
        return "\ufeff" + request.source;
      }, handle),
      "\ufeff猫😀",
    );
    assert.deepEqual(seen, { source: "猫😀", filename: "embedded.py", lineWidth: 60 });
    assert.equal(invoke("original"), "original");
    assert.equal(invoke("original", () => undefined), "original");
    assert.equal(invoke("original", () => ""), "");
    runtime.releaseConfig(handle);
    assert.throws(() => invoke("x", () => "y", handle), /unknown or released/);
  });
  test(`${name} callback errors are recoverable and cycles rejected`, () => {
    const { invoke } = load(name);
    for (
      const callback of [
        () => {
          throw new Error("child error");
        },
        () => Promise.resolve("x"),
        () => Promise.reject(new Error("async rejected")),
        () => 42,
        () => "\ud800",
        () => {
          throw {
            toString() {
              throw 1;
            },
          };
        },
        () => invoke("nested"),
      ]
    ) {
      assert.throws(() => invoke("x", callback));
      assert.equal(invoke("x", () => "recovered"), "recovered");
    }
  });
  test(`${name} host transfer handles memory growth and repeated results`, () => {
    const { invoke, wasm } = load(name);
    const large = "猫".repeat(100000);
    assert.equal(invoke("x", () => large), large);
    for (let i = 0; i < 100; i++) assert.equal(invoke("x", () => large), large);
    const baseline = wasm.memory.buffer.byteLength;
    for (let i = 0; i < 100; i++) assert.equal(invoke("x", () => large), large);
    assert.ok(wasm.memory.buffer.byteLength <= baseline);
  });
}

test("context composes Rust and Go instances and rejects indirect cycles", () => {
  const a = load("rust");
  const b = load("go");
  const context = createFormatterContext();
  context.addFormatter({
    extensions: ["md"],
    format: ({ source, onFormatEmbedded }) => a.invoke(source, onFormatEmbedded),
  });
  context.addFormatter({ extensions: ["py"], format: ({ source }) => b.runtime.format(source, "full") });
  assert.equal(context.format({ filename: "README.md", source: "hello" }), "HELLO");
  assert.equal(context.format({ filename: "x.py", source: "world" }), "WORLD");
  const cycle = () => a.invoke("x", () => b.invoke("x", () => a.invoke("x")));
  assert.throws(cycle, /reentrant/);
  assert.equal(a.invoke("ok"), "ok");
  assert.equal(b.invoke("ok"), "ok");
});

test("a child trap retires the child but the parent remains reusable", () => {
  const parent = load("rust");
  const child = load("go");
  assert.throws(() => parent.invoke("x", () => child.invoke("__trap")));
  assert.throws(() => child.invoke("x"), /unusable/);
  assert.equal(parent.invoke("recovered", () => "ok"), "ok");
});
