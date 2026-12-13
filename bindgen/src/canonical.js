import { FORMATTER as api, HOST as embedded } from "@wasm-fmt/runtime/canonical";

const resources = "[export]" + api;

export const exportsABI = new Map([
	["cabi_realloc", [4, 1]],
	[api + "#format", [12, 1]],
	[api + "#register-config", [2, 1]],
	[api + "#[dtor]config", [1, 0]],
	["cabi_post_" + api + "#format", [1, 0]],
	["cabi_post_" + api + "#register-config", [1, 0]],
]);
const importsABI = new Map([
	[resources + "/[resource-new]config", [1, 1]],
	[resources + "/[resource-drop]config", [1, 0]],
	[resources + "/[resource-rep]config", [1, 1]],
	[embedded + "/format-embedded", [7, 0]],
]);

export function inspectCanonical(module) {
	const seen = new Set();
	let hostImports = false;
	for (const { module: iface, name, kind } of WebAssembly.Module.imports(module)) {
		const key = iface + "/" + name;
		if (kind !== "function" || !importsABI.has(key) || seen.has(key)) {
			throw new Error("unsupported or duplicate import " + key);
		}
		seen.add(key);
		if (iface === embedded) hostImports = true;
	}
	const names = new Map(WebAssembly.Module.exports(module).map(({ name, kind }) => [name, kind]));
	if (names.get("memory") !== "memory") throw new Error("missing memory export");
	for (const key of exportsABI.keys()) {
		if (names.get(key) !== "function") throw new Error("missing canonical ABI export " + key);
	}
	return { names, hostImports };
}

// The producer validates WIT and encoding. Here we enforce an exact, unique
// top-level core module section, rather than matching a substring in metadata.
export function verifyPair(core, component) {
	const header = [0, 97, 115, 109, 13, 0, 1, 0];
	if (header.some((b, i) => component[i] !== b)) throw new Error("expected component header");
	let offset = header.length,
		count = 0;
	function readU32() {
		let n = 0;
		for (let i = 0; i < 5; i++) {
			const b = component[offset++];
			if (b === undefined || (i === 4 && b > 15)) throw new Error("invalid section length");
			n += (b & 127) * 2 ** (i * 7);
			if (b < 128) return n;
		}
		throw new Error("invalid section length");
	}
	while (offset < component.length) {
		const id = component[offset++];
		const size = readU32();
		const end = offset + size;
		if (end > component.length) throw new Error("truncated component");
		if (id === 1 && size === core.length && core.equals(component.subarray(offset, end))) count++;
		offset = end;
	}
	if (count !== 1) throw new Error("expected one byte-identical formatter core in component");
}

// The engine validates the binary before this reader runs. Reject type forms
// we cannot inspect rather than silently accepting an unverifiable ABI.
export function validateSignatures(bytes, initialize) {
	let offset = 8;
	const u32 = () => {
		let value = 0;
		let shift = 0;
		for (;;) {
			const byte = bytes[offset++];
			value += (byte & 127) * 2 ** shift;
			if ((byte & 128) === 0) return value;
			shift += 7;
		}
	};
	const string = () => {
		const length = u32();
		const value = new TextDecoder().decode(bytes.subarray(offset, offset + length));
		offset += length;
		return value;
	};
	const valueTypes = () =>
		Array.from({ length: u32() }, () => {
			const type = bytes[offset++];
			if (![0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f].includes(type)) {
				throw new Error("Bridge requires core value types, without typed references");
			}
			return type;
		});
	const types = [];
	const functions = [];
	const exports = new Map();
	const imports = [];
	while (offset < bytes.length) {
		const section = bytes[offset++];
		const length = u32();
		const end = offset + length;
		if (section === 1) {
			const count = u32();
			for (let i = 0; i < count; i++) {
				if (bytes[offset++] !== 0x60)
					throw new Error("Bridge requires core function types, without GC type declarations");
				types.push([valueTypes(), valueTypes()]);
			}
		} else if (section === 2) {
			const count = u32();
			for (let i = 0; i < count; i++) {
				const module = string();
				const name = string();
				const kind = bytes[offset++];
				if (kind !== 0) throw new Error("unsupported Bridge import");
				const type = u32();
				functions.push(type);
				imports.push({ module, name, type });
			}
		} else if (section === 3) {
			const count = u32();
			for (let i = 0; i < count; i++) functions.push(u32());
		} else if (section === 7) {
			const count = u32();
			for (let i = 0; i < count; i++) {
				const name = string();
				const kind = bytes[offset++];
				const index = u32();
				if (kind === 0) exports.set(name, index);
			}
		}
		offset = end;
	}
	const signature = (params, results) => [Array(params).fill(0x7f), Array(results).fill(0x7f)];
	const check = (name, type, expected) => {
		if (JSON.stringify(types[type]) !== JSON.stringify(expected)) {
			throw new Error(`invalid ${name} signature`);
		}
	};
	if (initialize !== undefined) {
		check(initialize, functions[exports.get(initialize)], signature(0, 0));
	}
	for (const { module, name, type } of imports) {
		const key = module + "/" + name;
		check(key, type, signature(...importsABI.get(key)));
	}
	for (const [name, arity] of exportsABI) {
		check(name, functions[exports.get(name)], signature(...arity));
	}
}
