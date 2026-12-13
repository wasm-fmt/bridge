import assert from "node:assert/strict";
import { test } from "node:test";
import { guests, loadGuest } from "./guests.js";

for (const guestName of guests) {
  test(`${guestName} guest implements partial updates`, () => {
    const { runtime } = loadGuest(guestName);

    assert.equal(runtime.format("alpha beta", "replacement"), "alpha BETA");
    assert.equal(runtime.format("abcd", "insertion"), "abXYcd");
    assert.equal(runtime.format("abcd", "deletion"), "ad");
    assert.equal(runtime.format("abcdef", "multiple"), "AbCDef!");
    assert.equal(runtime.format("ab", "same-position-insertions"), "aXYb");
    assert.equal(runtime.format("same", "empty"), "same");
    assert.equal(runtime.format("a💩b", "unicode"), "a猫b");
  });

  test(`${guestName} guest preserves explicit full, unchanged, and error results`, () => {
    const { runtime } = loadGuest(guestName);

    assert.equal(runtime.format("MiXeD", "full"), "MIXED");
    assert.equal(runtime.format("same", "identical-full"), "same");
    assert.equal(runtime.format("same", "unchanged"), "same");
    assert.throws(
      () => runtime.format("source", "error"),
      /requested conformance error/,
    );
    assert.throws(
      () => runtime.format("a💩b", "invalid-unicode-boundary"),
      /UTF-8/,
    );
  });

  test(`${guestName} guest implements the complete configuration lifecycle`, () => {
    const { runtime } = loadGuest(guestName);

    assert.equal(runtime.format("body", "config"), "body");
    assert.equal(runtime.format("body", "config", "inline:"), "inline:body");

    const handle = runtime.createConfig("registered:");
    assert.equal(runtime.format("body", "config", handle), "registered:body");
    assert.equal(runtime.format("again", "config", handle), "registered:again");
    assert.equal(
      runtime.formatRanges("abcdef", [], handle),
      "registered:ranges:empty",
    );

    runtime.releaseConfig(handle);
    assert.throws(
      () => runtime.format("body", "config", handle),
      /unknown or released config handle/,
    );

    assert.throws(
      () => runtime.createConfig(new Uint8Array([0xff])),
      /config must be valid UTF-8/,
    );
    assert.throws(
      () => runtime.format("body", "config", new Uint8Array([0xff])),
      /config must be valid UTF-8/,
    );
  });

  test(`${guestName} guest reclaims transient memory while retaining live configs`, () => {
    const { wasm, runtime } = loadGuest(guestName);
    const handle = runtime.createConfig("kept:");
    const source = "a".repeat(65536);
    const expected = "aaXY" + source.slice(2);
    for (let index = 0; index < 256; index++) {
      assert.equal(runtime.format(source, "insertion", handle), expected);
    }
    // A generous ceiling detects an allocator that never reclaims per-call data.
    assert.ok(wasm.memory.buffer.byteLength < 16 * 1024 * 1024);
    assert.equal(runtime.format("body", "config", handle), "kept:body");
    runtime.releaseConfig(handle);
  });

  test(`${guestName} guest accepts missing, empty, and arbitrary ranges`, () => {
    const { runtime } = loadGuest(guestName);

    assert.equal(runtime.formatRanges("abcdef", []), "ranges:empty");
    assert.equal(
      runtime.formatRanges("abcdef", [{ start: 1, end: 4 }]),
      "ranges:one:1-4",
    );
    assert.equal(
      runtime.formatRanges("abcdef", [
        { start: 4, end: 6 },
        { start: 1, end: 5 },
        { start: 1, end: 5 },
        { start: 3, end: 3 },
      ]),
      "ranges:many:4-6,1-5,1-5,3-3",
    );
    assert.equal(
      runtime.formatRanges("a💩b", [
        { start: 1, end: 5 },
        { start: 5, end: 6 },
      ]),
      "ranges:many:1-5,5-6",
    );
    assert.equal(
      runtime.formatRanges(
        "abcdef",
        [{ start: 4, end: 6 }],
        "range-partial",
      ),
      "Xbcdef",
    );
  });
}
