import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createBridgeHost } from "@wasm-fmt/runtime";
import { inspectCanonical, validateSignatures, verifyPair } from "./canonical.js";
import { normalizeApiExports, normalizeConfig } from "./config.js";
import { planOutput, writeOutput } from "./output.js";

/**
 * @param {import("./index.js").BindingsConfig} input
 * @param {import("./index.js").GenerateBindingsOptions} [options]
 * @returns {Promise<import("./index.js").GenerateBindingsResult>}
 */
export async function generateBindings(input, options = {}) {
	const baseDir = resolve(options.baseDir ?? process.cwd());
	const config = normalizeConfig(input, baseDir);
	const outputs = await planOutput(config);

	const wasmBytes = await readFile(config.wasm);
	const module = new WebAssembly.Module(wasmBytes);
	const { names, hostImports } = inspectCanonical(module);
	const initialize = resolveInitialize(names, config.initialize);
	validateSignatures(wasmBytes, initialize);
	verifyPair(wasmBytes, await readFile(config.component));
	const adapter = await loadAdapter(config.adapter);
	const apiExports = discoverApi(adapter, module, initialize, config.adapter);

	const files = await writeOutput(config, outputs, { ...config, apiExports, initialize });
	return {
		outDir: config.outDir,
		files,
		exports: apiExports,
		initialize,
		hostImports,
	};
}

/**
 * @param {string} adapter
 */
async function loadAdapter(adapter) {
	let adapterModule;
	try {
		adapterModule = await import(pathToFileURL(adapter).href);
	} catch (error) {
		throw new Error(`failed to load formatter adapter ${adapter}`, { cause: error });
	}
	const value = adapterModule.default;
	if (value === null || typeof value !== "object" || typeof value.create !== "function") {
		throw new TypeError(`formatter adapter ${adapter} must default-export an object with create(wasm)`);
	}
	return value;
}

/**
 * Calls the formatter adapter against a disposable build-time instance and
 * uses its enumerable own function properties as the package's public API.
 *
 * @param {{ create(wasm: WebAssembly.Exports, host: import("@wasm-fmt/runtime").BridgeHost): unknown }} adapter
 * @param {WebAssembly.Module} module
 * @param {string | undefined} initialize
 * @param {string} adapterPath
 */
function discoverApi(adapter, module, initialize, adapterPath) {
	const host = createBridgeHost();
	const instance = new WebAssembly.Instance(module, host.imports);
	const wasm = instance.exports;
	if (initialize !== undefined) {
		wasm[initialize]();
	}

	let api;
	try {
		api = adapter.create(wasm, host);
	} catch (error) {
		throw new Error(`formatter adapter ${adapterPath} failed while creating its build-time API`, { cause: error });
	}
	if (api === null || typeof api !== "object") {
		throw new TypeError(`formatter adapter ${adapterPath} create(wasm) must return an object`);
	}

	const names = normalizeApiExports(Object.keys(api));
	for (const name of names) {
		if (typeof api[name] !== "function") {
			throw new TypeError(`formatter adapter API export ${name} must be a function`);
		}
	}
	return names;
}

/**
 * @param {Map<string, string>} exportsByName
 * @param {"auto" | false | string} option
 */
function resolveInitialize(exportsByName, option) {
	if (option === false) {
		return undefined;
	}
	if (option === "auto") {
		return exportsByName.get("_initialize") === "function" ? "_initialize" : undefined;
	}
	if (exportsByName.get(option) !== "function") {
		throw new Error(`configured initializer ${option} is not a Wasm function export`);
	}
	return option;
}
