import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_TARGETS = ["bundler", "node", "esm", "web", "vite"];
const TARGETS = new Set(DEFAULT_TARGETS);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED_API_NAMES = new Set([
	"await",
	"arguments",
	"break",
	"case",
	"catch",
	"class",
	"const",
	"continue",
	"debugger",
	"default",
	"delete",
	"do",
	"else",
	"enum",
	"eval",
	"export",
	"extends",
	"false",
	"finally",
	"for",
	"function",
	"if",
	"implements",
	"import",
	"in",
	"instanceof",
	"interface",
	"let",
	"new",
	"null",
	"package",
	"private",
	"protected",
	"public",
	"return",
	"static",
	"super",
	"switch",
	"this",
	"throw",
	"true",
	"try",
	"typeof",
	"var",
	"void",
	"while",
	"with",
	"yield",
	"initAsync",
	"initSync",
]);

/**
 * @param {unknown} input
 * @param {string} baseDir
 */
export function normalizeConfig(input, baseDir) {
	assertObject(input, "bindings config");
	if (input.exports !== undefined) {
		throw new Error("bindings config exports are inferred from adapter.create(wasm) and must not be declared");
	}

	const name = requireString(input.name, "name");
	if (!name.split("-").every((part) => IDENTIFIER.test(part)) || RESERVED_API_NAMES.has(name)) {
		throw new Error(`name must be a safe file prefix; received ${JSON.stringify(name)}`);
	}

	const prefix = name + (name.includes("-") ? "-" : "_");
	const wasm = resolve(baseDir, requireString(input.wasm, "wasm"));
	const wasmFile = requireFileName(input.wasmFile ?? basename(wasm), "wasmFile");
	const adapter = resolve(baseDir, requireString(input.adapter, "adapter"));
	const adapterFile =
		input.adapterFile === undefined ? `${prefix}binding.js` : requireFileName(input.adapterFile, "adapterFile");

	assertObject(input.types, "types");
	const mainTypes = resolve(baseDir, requireString(input.types.main, "types.main"));
	const mainTypesFile =
		input.types.mainFile === undefined ? `${name}.d.ts` : requireFileName(input.types.mainFile, "types.mainFile");

	const outDirValue = input.outDir === undefined ? "pkg" : requireString(input.outDir, "outDir");
	const outDir = resolve(baseDir, outDirValue);
	if (input.clean !== undefined && typeof input.clean !== "boolean") {
		throw new TypeError("clean must be a boolean");
	}
	const clean = input.clean ?? false;
	const targets = normalizeTargets(input.targets);
	const assets = normalizeAssets(input.assets, baseDir);
	const component = join(dirname(wasm), basename(wasm, ".wasm") + ".component.wasm");
	assets.push({ from: component, to: `${name}.component.wasm` });
	if (input.bundleRuntime !== undefined && typeof input.bundleRuntime !== "boolean") {
		throw new TypeError("bundleRuntime must be a boolean");
	}
	let runtime = "@wasm-fmt/runtime";
	if (input.bundleRuntime) {
		const source = new URL("./host.js", import.meta.resolve("@wasm-fmt/runtime"));
		const file = `${prefix}runtime.js`;
		assets.push({ from: fileURLToPath(source), to: file });
		assets.push({ from: fileURLToPath(new URL("../LICENSE-MIT", source)), to: "LICENSE-Bridge.txt" });
		runtime = `./${file}`;
	}
	const initialize = normalizeInitialize(input.initialize);

	if (!isInside(baseDir, outDir)) {
		throw new Error("output directory must stay within the config directory");
	}
	if (clean && relative(baseDir, outDir) === "") {
		throw new Error("clean output directory must be a strict descendant of the config directory");
	}

	const copies = [
		{ field: "wasm", label: "wasmFile", from: wasm, to: wasmFile, requireFile: true },
		{ field: "adapter", label: "adapterFile", from: adapter, to: adapterFile, requireFile: true },
		{ field: "types.main", label: "types.mainFile", from: mainTypes, to: mainTypesFile, requireFile: true },
		...assets.map(({ from, to }, index) => ({
			field: `assets[${index}]`,
			label: `assets[${index}].to`,
			from,
			to,
			requireFile: false,
		})),
	];
	for (const { from } of copies) {
		if (clean && isInside(outDir, from)) {
			throw new Error(`cannot clean output directory containing source asset ${from}`);
		}
	}

	return {
		baseDir,
		prefix,
		runtime,
		name,
		component,
		wasm,
		wasmFile,
		adapter,
		adapterFile,
		mainTypesFile,
		outDir,
		clean,
		targets,
		copies,
		initialize,
	};
}

/**
 * @param {unknown} value
 */
function normalizeTargets(value) {
	const targets = value === undefined ? [...DEFAULT_TARGETS] : requireArray(value, "targets");
	const result = [];
	const seen = new Set();
	for (const target of targets) {
		if (typeof target !== "string" || !TARGETS.has(target)) {
			throw new Error(`unknown bindings target ${JSON.stringify(target)}`);
		}
		if (seen.has(target)) {
			throw new Error(`duplicate bindings target ${target}`);
		}
		seen.add(target);
		result.push(target);
	}
	if (result.length === 0) {
		throw new Error("targets must not be empty");
	}
	return result;
}

/**
 * @param {unknown} value
 */
export function normalizeApiExports(value) {
	const exports = requireArray(value, "exports");
	const result = [];
	const seen = new Set();
	for (const name of exports) {
		if (
			typeof name !== "string" ||
			!IDENTIFIER.test(name) ||
			name.startsWith("__bridge_") ||
			RESERVED_API_NAMES.has(name)
		) {
			throw new Error(`invalid formatter adapter API export ${JSON.stringify(name)}`);
		}
		if (seen.has(name)) {
			throw new Error(`duplicate formatter adapter API export ${name}`);
		}
		seen.add(name);
		result.push(name);
	}
	if (result.length === 0) {
		throw new Error("formatter adapter create(wasm) must expose at least one enumerable function");
	}
	return result;
}

/**
 * @param {unknown} value
 * @param {string} baseDir
 */
function normalizeAssets(value, baseDir) {
	if (value === undefined) {
		return [];
	}
	const assets = requireArray(value, "assets");
	return assets.map((asset, index) => {
		if (typeof asset === "string") {
			const from = resolve(baseDir, asset);
			return { from, to: basename(from) };
		}
		assertObject(asset, `assets[${index}]`);
		const from = resolve(baseDir, requireString(asset.from, `assets[${index}].from`));
		const to = asset.to === undefined ? basename(from) : requireRelativeOutput(asset.to, `assets[${index}].to`);
		return { from, to };
	});
}

/**
 * @param {unknown} value
 * @returns {"auto" | false | string}
 */
function normalizeInitialize(value) {
	if (value === undefined || value === "auto") {
		return "auto";
	}
	if (value === false) {
		return false;
	}
	if (typeof value === "string" && IDENTIFIER.test(value) && !RESERVED_API_NAMES.has(value)) {
		return value;
	}
	throw new Error('initialize must be "auto", false, or a safe Wasm function export name');
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function requireString(value, name) {
	if (typeof value !== "string" || value.length === 0) {
		throw new TypeError(`${name} must be a non-empty string`);
	}
	return value;
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function requireFileName(value, name) {
	const result = requireString(value, name);
	if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(result)) {
		throw new Error(`${name} must be a portable file name using letters, digits, underscores, dots, or hyphens`);
	}
	return result;
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function requireRelativeOutput(value, name) {
	const result = requireString(value, name);
	const parts = result.split(/[\\/]/);
	if (
		isAbsolute(result) ||
		parts.includes("..") ||
		normalize(result) === "." ||
		result.endsWith("/") ||
		result.endsWith("\\")
	) {
		throw new Error(`${name} must stay within the output directory`);
	}
	return result;
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function requireArray(value, name) {
	if (!Array.isArray(value)) {
		throw new TypeError(`${name} must be an array`);
	}
	return value;
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function assertObject(value, name) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new TypeError(`${name} must be an object`);
	}
}

/**
 * @param {string} parent
 * @param {string} child
 */
export function isInside(parent, child) {
	const path = relative(parent, child);
	return path.length === 0 || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}
