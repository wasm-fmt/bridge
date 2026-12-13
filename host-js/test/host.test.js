import assert from "node:assert/strict";
import test from "node:test";
import { createBridgeHost, FORMATTER, HOST } from "@wasm-fmt/runtime";

const format = FORMATTER + "#format";
const register = FORMATTER + "#register-config";
const destroy = FORMATTER + "#[dtor]config";
const encoder = new TextEncoder();

// A small core stub lets each case control individual ABI operations, including
// results a well-formed guest would never emit. Conformance uses real guests.
function fixture(options = {}) {
	const host = createBridgeHost();
	const memory = options.memory ?? new WebAssembly.Memory({ initial: 1 });
	const calls = [];
	const posts = [];
	const drops = [];
	const resources = host.imports["[export]" + FORMATTER];
	const bytes = (p, n) => new Uint8Array(memory.buffer, p >>> 0, n);
	const words = (p, ...values) => {
		const view = new DataView(memory.buffer);
		values.forEach((value, index) => view.setUint32(p + index * 4, value, true));
		return p;
	};
	let cursor = 1024;
	const wasm = {
		memory,
		cabi_realloc(ptr, prev, align, length) {
			assert.deepEqual([ptr, prev], [0, 0]);
			const p = Math.ceil(cursor / align) * align;
			cursor = p + length;
			return p;
		},
		[format]: Object.defineProperty((...args) => {
			calls.push(args);
			return options.run?.({ args, words, bytes, host, memory }) ?? words(16, 0, 0);
		}, "length", { value: 12 }),
		[register](p, n) {
			const id = resources["[resource-new]config"](73);
			return words(32, 0, id);
		},
		[destroy](rep) { drops.push(rep); },
		["cabi_post_" + format](p) { posts.push(p); },
		["cabi_post_" + register](p) { posts.push(p); },
		...options.exports,
	};
	return { wasm, host, calls, posts, drops, bytes, words, runtime: host.createRuntime(wasm, { encodeConfig: options.encodeConfig }) };
}

test("format lowers into twelve slots with separate UTF-8, config and range allocations", () => {
	const { runtime, calls, bytes, posts } = fixture({ encodeConfig: value => value });
	const config = Uint8Array.of(0xff, 0, 42);
	const ranges = [{ start: 1, end: 4 }];
	assert.equal(runtime.invoke({ source: "a猫b", filename: "a.cc", config, ranges }), "a猫b");
	const [s, n, file, f, m, configured, kind, c, size, ranged, r, count] = calls[0];
	assert.equal(calls[0].length, 12);
	assert.deepEqual([n, file, m, configured, kind, size, ranged, count], [5, 1, 4, 1, 0, 3, 1, 1]);
	assert.deepEqual(bytes(s, n), encoder.encode("a猫b"));
	assert.deepEqual(bytes(f, m), encoder.encode("a.cc"));
	assert.deepEqual(bytes(c, size), config);
	assert.equal(r % 4, 0);
	assert.deepEqual([...bytes(r, 8)], [1, 0, 0, 0, 4, 0, 0, 0]);
	assert.deepEqual(posts, [16]);
});

test("absent and empty strings, configs and ranges are distinct", () => {
	const { runtime, calls } = fixture({ encodeConfig: () => new Uint8Array() });
	runtime.format("");
	runtime.invoke({ source: "", filename: "", config: {}, ranges: [] });
	assert.deepEqual(calls[0].slice(2), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	assert.deepEqual(calls[1].slice(2), [1, 1, 0, 1, 0, 1, 0, 1, 4, 0]);
});

test("resource handles lower to the defining guest's representation and drop exactly once", () => {
	const { runtime, calls, posts, drops } = fixture({ encodeConfig: () => Uint8Array.of(255) });
	const handle = runtime.createConfig({});
	runtime.format("x", handle);
	assert.deepEqual(calls[0].slice(5, 9), [1, 1, 73, 0]);
	assert.deepEqual(posts, [32, 16]);
	assert.throws(() => fixture().runtime.format("x", handle), /unknown or released/);
	runtime.releaseConfig(handle);
	runtime.releaseConfig(handle);
	assert.deepEqual(drops, [73]);
	assert.throws(() => runtime.format("x", handle), /released/);
});

test("a diagnostic runs post-return and leaves the guest usable", () => {
	const { runtime, posts } = fixture({
		run({ args, words, bytes }) {
			if (args[1] === 1) {
				bytes(64, 3).set(encoder.encode("猫"));
				return words(16, 1, 64, 3);
			}
		},
	});
	assert.throws(() => runtime.format("x"), /猫/);
	assert.equal(runtime.format("ok"), "ok");
	assert.deepEqual(posts, [16, 16]);
});

test("invalid input and config encoder failures are recoverable before guest entry", () => {
	const { runtime, calls } = fixture({ encodeConfig(value) {
		if (value === 1) return runtime.format("nested");
		return value;
	} });
	for (const ranges of [null, {}, [null], [{ start: -1, end: 0 }], [{ start: 0.5, end: 2 }],
		[{ start: 3, end: 0 }], [{ start: 1, end: 2 }], [{ start: 0, end: 4 }]]) {
		assert.throws(() => runtime.formatRanges("猫", ranges));
	}
	assert.throws(() => runtime.format("\ud800"), /UTF-16/);
	assert.throws(() => runtime.format("", "\udfff"), /UTF-16/);
	assert.throws(() => runtime.invoke({ source: "", onFormatEmbedded: true }), /callback/);
	assert.throws(() => runtime.createConfig(1), /reentrant/);
	assert.throws(() => runtime.createConfig([]), /Uint8Array/);
	assert.throws(() => runtime.createConfig(Promise.reject(Error("async"))), /Uint8Array/);
	assert.equal(calls.length, 0);
	assert.equal(runtime.format("ok"), "ok");
});

test("each host and unshared memory has a single runtime owner", () => {
	const { host, wasm } = fixture();
	assert.throws(() => host.createRuntime(wasm), /owner/);
	assert.throws(() => createBridgeHost().createRuntime({ ...wasm }), /owner/);
	assert.throws(() => fixture({ memory: new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }) }), /unshared/);
	assert.throws(() => fixture({ exports: { [format]() {} } }), /incompatible/);
});

test("UTF-8 edits use the original source and the current memory after growth", () => {
	const { runtime } = fixture({ run({ words, memory, bytes }) {
		memory.grow(1);
		bytes(65536, 2).set([65, 66]);
		words(48, 1, 1, 65536, 1, 1, 4, 65537, 1);
		return words(16, 0, 2, 48, 2);
	} });
	assert.equal(runtime.formatRanges("a猫b", [{ start: 1, end: 4 }]), "aABb");
});

for (const [label, run] of [
	["unknown result", ({ words }) => words(16, 2)],
	["unknown update", ({ words }) => words(16, 0, 3)],
	["misaligned result", () => 17],
	["out-of-bounds result", () => 65528],
	["out-of-bounds string", ({ words }) => words(16, 0, 1, 65535, 2)],
	["invalid UTF-8", ({ words, bytes }) => { bytes(64, 1)[0] = 255; return words(16, 0, 1, 64, 1); }],
	["invalid diagnostic", ({ words }) => words(16, 1, 65535, 2)],
	["misaligned edits", ({ words }) => words(16, 0, 2, 49, 1)],
	["oversized list", ({ words }) => words(16, 0, 2, 48, 0xffffffff)],
	["split UTF-8", ({ words }) => { words(48, 0, 2, 64, 1); return words(16, 0, 2, 48, 1); }],
	["overlapping edits", ({ words }) => { words(48, 0, 4, 96, 0, 1, 1, 96, 0); return words(16, 0, 2, 48, 2); }],
	["invalid width", ({ host }) => host.imports[HOST]["format-embedded"](0, 0, 64, 1, 1, 0, 16)],
	["missing filename", ({ host }) => host.imports[HOST]["format-embedded"](0, 0, 64, 0, 0, 0, 16)],
]) {
	test(`malformed guest data retires the instance before post-return: ${label}`, () => {
		const { runtime, posts } = fixture({ run });
		assert.throws(() => runtime.format("a猫b"));
		assert.deepEqual(posts, []);
		assert.throws(() => runtime.format("ok"), /unusable/);
	});
}

for (const [name, length, invoke] of [
	["cabi_realloc", 4, r => r.format("x")],
	[format, 12, r => r.format("x")],
	["cabi_post_" + format, 1, r => r.format("x")],
	[register, 2, r => r.createConfig()],
	["cabi_post_" + register, 1, r => r.createConfig()],
	[destroy, 1, r => r.releaseConfig(r.createConfig())],
]) {
	test(`trap in ${name} invalidates all subsequent calls`, () => {
		const fail = Object.defineProperty(() => { throw new WebAssembly.RuntimeError("trap"); }, "length", { value: length });
		const { runtime } = fixture({ exports: { [name]: fail }, encodeConfig: () => new Uint8Array() });
		assert.throws(() => invoke(runtime), WebAssembly.RuntimeError);
		assert.throws(() => runtime.format("ok"), /unusable/);
		assert.throws(() => runtime.createConfig(), /unusable/);
	});
}

test("signed i32 pointers above 2 GiB address the upper half of memory", () => {
	const { runtime, bytes } = fixture({
		memory: new WebAssembly.Memory({ initial: 32769 }),
		exports: { cabi_realloc(a, b, c, n) { return -2147483648; } },
		run: ({ words }) => words(16, 0, 1, 0x80000000, 3),
	});
	assert.equal(runtime.format("猫"), "猫");
	assert.deepEqual(bytes(0x80000000, 3), encoder.encode("猫"));
});
