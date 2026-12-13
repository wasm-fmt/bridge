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
export const importsABI = new Map([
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
	return { names, hostImports, endpoints: [api + "#format"] };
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
