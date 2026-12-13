// Synchronous wasm32 Canonical ABI for the two worlds in bridge.wit.
// Exposes only the public adapter, never the instance's raw representation pointers.
export const FORMATTER = "wasm-fmt:bridge/formatter@0.2.0";
export const HOST = "wasm-fmt:bridge/host@0.2.0";
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const u32 = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
class GuestError extends Error {}

function expect(condition) {
	if (!condition) throw new Error("malformed canonical ABI response");
}

export function discardAsyncResult(value) {
	if (value instanceof Promise) Promise.prototype.then.call(value, undefined, () => {});
}

function valid(s) {
	if (typeof s !== "string" || /[\ud800-\udfff]/u.test(s)) throw new TypeError("expected well-formed UTF-16 string");
}

function lengthOf(s) {
	if (typeof Buffer !== "undefined") return Buffer.byteLength(s, "utf8");
	let len = s.length;
	for (let i = 0; i < s.length; ++i) {
		const b = s.charCodeAt(i);
		if (b > 127) len += b < 2048 || (b >= 0xd800 && b <= 0xdfff) ? 1 : 2;
	}
	return len;
}

function span(input, start, end) {
	const boundary = (p) => p === input.length || (input[p] & 0xc0) !== 0x80;
	if (!u32(start) || !u32(end) || start > end || end > input.length || !boundary(start) || !boundary(end))
		throw new RangeError("invalid UTF-8 byte range");
}

function rangeBytes(input, ranges) {
	if (ranges === undefined) return;
	if (!Array.isArray(ranges) || ranges.length > 0x1fffffff) throw new TypeError("invalid ranges");
	const out = new Uint8Array(ranges.length * 8);
	if (!out.length) return out;
	const view = new DataView(out.buffer);
	for (let i = 0; i < ranges.length; ++i) {
		const { start, end } = ranges[i];
		span(input, start, end);
		view.setUint32(i * 8, start, true);
		view.setUint32(i * 8 + 4, end, true);
	}
	return out;
}

const ownedMemories = new WeakSet();
export function createBridgeHost() {
	let memory, alloc, run, register, after, afterRegister, destroy;
	// Host handles are unforgeable symbols. Only the guest sees canonical indices.
	const ids = new Map();
	const handles = new Map();
	let state = "ready";
	let next = 1;
	let callback;
	let acceptingCallback = false;

	function drop(id) {
		const rep = ids.get(id);
		expect(rep !== undefined);
		ids.delete(id);
		destroy(rep);
	}
	const imports = {
		["[export]" + FORMATTER]: {
			"[resource-new]config"(rep) {
				expect(state === "register" && next < 0x80000000);
				ids.set(next, rep);
				return next++;
			},
			"[resource-drop]config": drop,
			"[resource-rep]config"(id) {
				expect(ids.has(id));
				return ids.get(id);
			},
		},
		[HOST]: { "format-embedded": embedded },
	};
	const bytes = (p, n) => new Uint8Array(memory.buffer, p >>> 0, n >>> 0);
	const read = (p, n) => dec.decode(bytes(p, n));
	const view = (p, n) => {
		expect((p & 3) === 0);
		return new DataView(memory.buffer, p >>> 0, n);
	};
	// Each parameter is a separate guest-owned allocation. Empty slices use
	// an aligned non-null sentinel and never call realloc.
	function send(s) {
		const n = lengthOf(s);
		if (!u32(n)) throw new RangeError("string too long for wasm32");
		if (!n) return [1, 0];
		const p = alloc(0, 0, 1, n);
		expect(enc.encodeInto(s, bytes(p, n)).written === n);
		return [p, n];
	}

	function copy(b, align = 1) {
		if (!b.length) return align;
		const p = alloc(0, 0, align, b.length);
		expect((p & (align - 1)) === 0);
		bytes(p, b.length).set(b);
		return p;
	}

	function stringAt(v, i) {
		return read(v.getUint32(i, true), v.getUint32(i + 4, true));
	}

	function edits(source, encoded, p, count) {
		const v = view(p, count * 16);
		if (!count) return source;
		const input = encoded ?? enc.encode(source);
		let at = 0;
		const chunks = [];
		for (let i = 0; i < count * 16; i += 16) {
			const a = v.getUint32(i, true);
			const b = v.getUint32(i + 4, true);
			span(input, a, b);
			expect(a >= at);
			chunks.push(dec.decode(input.subarray(at, a)), stringAt(v, i + 8));
			at = b;
		}
		chunks.push(dec.decode(input.subarray(at)));
		return chunks.join("");
	}

	function lift(p, source, encoded) {
		// result<update, string> has an outer tag at 0. The update tag or
		// error string begins at 4, and full/edits use the pair at 8.
		const v = view(p, 16);
		if (v.getUint8(0) === 1) return new GuestError(stringAt(v, 4));
		expect(v.getUint8(0) === 0);
		switch (v.getUint8(4)) {
			case 0:
				return source;
			case 1:
				return stringAt(v, 8);
			case 2:
				return edits(source, encoded, v.getUint32(8, true), v.getUint32(12, true));
			default:
				throw new Error("bad update tag");
		}
	}

	function embedded(s, n, f, m, hasWidth, width, out) {
		expect(acceptingCallback && m && (hasWidth === 0 || (hasWidth === 1 && width !== 0)));
		acceptingCallback = false;
		const req = { source: read(s, n), filename: read(f, m), lineWidth: hasWidth ? width >>> 0 : undefined };
		let failed = false;
		let result;
		try {
			result = callback?.(req);
			if (result instanceof Promise) {
				discardAsyncResult(result);
				throw new TypeError("embedded formatter must return synchronously");
			}
			if (result !== undefined) valid(result);
		} catch (e) {
			failed = true;
			try {
				result = String(e?.message ?? e).replace(/[\ud800-\udfff]/gu, "\ufffd");
			} catch {
				result = "embedded formatter failed";
			}
		}
		const [ptr, len] = result === undefined ? [0, 0] : send(result);
		const v = view(out, 16); // allocation can grow memory
		v.setUint8(0, Number(failed));
		if (!failed) v.setUint8(4, Number(result !== undefined));
		v.setUint32(failed ? 4 : 8, ptr, true);
		v.setUint32(failed ? 8 : 12, len, true);
		acceptingCallback = true;
	}
	// Only validation before the first guest call and typed errors after
	// post-return are recoverable. A trap invalidates all resources.
	function enter(operation, fn) {
		if (state === "retired") throw new Error("unusable instance");
		if (state !== "ready") throw new Error("reentrant formatter invocation");
		state = "preflight";
		try {
			const result = fn(() => {
				state = operation;
			});
			state = "ready";
			if (result instanceof GuestError) throw result;
			return result;
		} catch (e) {
			if (state === "preflight") state = "ready";
			if (state !== "ready") {
				state = "retired";
				handles.clear();
				ids.clear();
			}
			throw e;
		} finally {
			callback = undefined;
			acceptingCallback = false;
		}
	}

	function createRuntime(wasm, { encodeConfig } = {}) {
		if (memory || ownedMemories.has(wasm.memory)) throw new Error("instance already has a runtime owner");
		if (!(wasm.memory instanceof WebAssembly.Memory) || !(wasm.memory.buffer instanceof ArrayBuffer)) {
			throw new TypeError("Bridge requires an unshared WebAssembly memory");
		}
		if (encodeConfig !== undefined && typeof encodeConfig !== "function") {
			throw new TypeError("encodeConfig must be a function");
		}
		alloc = wasm.cabi_realloc;
		run = wasm[FORMATTER + "#format"];
		register = wasm[FORMATTER + "#register-config"];
		after = wasm["cabi_post_" + FORMATTER + "#format"];
		afterRegister = wasm["cabi_post_" + FORMATTER + "#register-config"];
		destroy = wasm[FORMATTER + "#[dtor]config"];
		for (const [fn, count] of [
			[run, 12],
			[register, 2],
			[after, 1],
			[afterRegister, 1],
			[destroy, 1],
			[alloc, 4],
		]) {
			if (typeof fn !== "function" || fn.length !== count)
				throw new TypeError("incompatible wasm-fmt canonical ABI");
		}
		memory = wasm.memory;
		ownedMemories.add(memory);

		function encode(value) {
			if (!encodeConfig) throw new TypeError("formatter does not accept configuration");
			const b = encodeConfig(value);
			if (!(b instanceof Uint8Array) || !u32(b.length)) {
				discardAsyncResult(b);
				throw new TypeError("encodeConfig must return a u32-sized Uint8Array");
			}
			return b;
		}
		function invoke(request) {
			return enter("format", (start) => {
				const { source, filename, config, onFormatEmbedded, ranges } = request;
				valid(source);
				if (filename !== undefined) valid(filename);
				if (onFormatEmbedded !== undefined && typeof onFormatEmbedded !== "function")
					throw new TypeError("expected synchronous callback");
				const encoded = ranges?.length ? enc.encode(source) : undefined;
				const rangeData = rangeBytes(encoded, ranges);
				const borrowed = typeof config === "symbol";
				const rep = borrowed ? ids.get(handles.get(config)) : undefined;
				if (borrowed && rep === undefined) throw new Error("unknown or released config handle");
				const inline = !borrowed && config !== undefined ? encode(config) : undefined;
				start();
				const [s, n] = encoded ? [copy(encoded), encoded.length] : send(source);
				const [f, m] = filename === undefined ? [0, 0] : send(filename);
				// A borrowed config lowers to its representation in its defining guest.
				const c = borrowed ? rep : inline ? copy(inline) : 0;
				const r = rangeData ? copy(rangeData, 4) : 0;
				callback = onFormatEmbedded;
				acceptingCallback = true;
				const ptr = run(
					s,
					n,
					+(filename !== undefined),
					f,
					m,
					+(config !== undefined),
					+borrowed,
					c,
					inline?.length ?? 0,
					+(rangeData !== undefined),
					r,
					(rangeData?.length ?? 0) / 8,
				);
				acceptingCallback = false;
				const result = lift(ptr, source, encoded);
				after(ptr);
				return result;
			});
		}
		function format(source, filename, config, ranges) {
			if (filename !== undefined && typeof filename !== "string") {
				if (config !== undefined) throw new TypeError("filename must be a string");
				config = filename;
				filename = undefined;
			}
			return invoke({ source, filename, config, ranges });
		}
		return {
			format,
			invoke,
			formatRanges: (s, ranges, f, c) => format(s, f, c, ranges),
			createConfig(config) {
				return enter("register", (start) => {
					const data = encode(config);
					start();
					const expected = next;
					const input = copy(data);
					const ptr = register(input, data.length);
					const v = view(ptr, 12);
					const tag = v.getUint8(0);
					expect(tag === 0 || tag === 1);
					const id = v.getUint32(4, true);
					const err = tag ? new GuestError(stringAt(v, 4)) : null;
					afterRegister(ptr);
					if (err) {
						expect(next === expected);
						return err;
					}
					expect(next === expected + 1 && id === expected && ids.has(id));
					const handle = Symbol("config");
					handles.set(handle, id);
					return handle;
				});
			},
			releaseConfig(handle) {
				return enter("release", (start) => {
					if (!handles.has(handle)) return;
					start();
					drop(handles.get(handle));
					handles.delete(handle);
				});
			},
		};
	}
	return Object.freeze({ imports, createRuntime });
}
