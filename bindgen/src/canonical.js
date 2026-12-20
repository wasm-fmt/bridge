import { FORMATTER as api, HOST as embedded } from "@wasm-fmt/runtime";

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

// The engine has already validated the module. Keep one slot per type index,
// including non-functions and every member of an explicit recursive group.
// Only all-i32 signatures can match the Bridge ABI.
function readTypes(byte, u32) {
	function storageType() {
		const type = byte();
		if (type >= 0x7b && type <= 0x7f) return type; // vector and number types
		if (type >= 0x69 && type <= 0x74) return type; // shorthand references
		if (type === 0x77 || type === 0x78) return type; // packed fields
		if (type === 0x63 || type === 0x64) {
			// ref null / ref. An abstract heap type or s33 index occupies
			// one LEB128 value. Only its length matters here.
			u32();
			return type;
		}
		throw new Error("unsupported Wasm storage type");
	}

	function i32Arity() {
		const count = u32();
		let allI32 = true;
		for (let i = 0; i < count; i++) {
			if (storageType() !== 0x7f) allI32 = false;
		}
		return allI32 ? count : undefined;
	}

	function subtype(form) {
		if (form === 0x4f || form === 0x50) {
			for (let supers = u32(); supers > 0; supers--) u32();
			form = byte();
		}
		if (form === 0x60) return [i32Arity(), i32Arity()];
		if (form !== 0x5e && form !== 0x5f) throw new Error("unsupported Wasm composite type");
		const fields = form === 0x5e ? 1 : u32(); // array or struct
		for (let i = 0; i < fields; i++) {
			storageType();
			byte(); // mutability
		}
		return undefined;
	}

	const types = [];
	for (let groups = u32(); groups > 0; groups--) {
		const form = byte();
		if (form === 0x4e) {
			for (let members = u32(); members > 0; members--) types.push(subtype(byte()));
		} else {
			types.push(subtype(form));
		}
	}
	return types;
}

export function validateSignatures(bytes, initialize) {
	let offset = 8;
	const readByte = () => bytes[offset++];
	const u32 = () => {
		let value = 0;
		let shift = 0;
		for (;;) {
			const byte = readByte();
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
	let types = [];
	const functions = [];
	const exports = new Map();
	const imports = [];
	while (offset < bytes.length) {
		const section = readByte();
		const length = u32();
		const end = offset + length;
		if (section === 1) {
			types = readTypes(readByte, u32);
		} else if (section === 2) {
			const count = u32();
			for (let i = 0; i < count; i++) {
				const module = string();
				const name = string();
				const kind = readByte();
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
				const kind = readByte();
				const index = u32();
				if (kind === 0) exports.set(name, index);
			}
		}
		offset = end;
	}
	const check = (name, type, [params, results]) => {
		const actual = types[type];
		if (!actual || actual[0] !== params || actual[1] !== results) {
			throw new Error(`invalid ${name} signature`);
		}
	};
	if (initialize !== undefined) {
		check(initialize, functions[exports.get(initialize)], [0, 0]);
	}
	for (const { module, name, type } of imports) {
		const key = module + "/" + name;
		check(key, type, importsABI.get(key));
	}
	for (const [name, arity] of exportsABI) {
		check(name, functions[exports.get(name)], arity);
	}
}
