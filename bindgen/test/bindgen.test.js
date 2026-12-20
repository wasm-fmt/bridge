import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { generateBindings } from "@wasm-fmt/bindgen";

const execFileAsync = promisify(execFile);
const formatter = "wasm-fmt:bridge/formatter@0.2.0";
const host = "wasm-fmt:bridge/host@0.2.0";
const signatures = {
	cabi_realloc: [4, 1],
	[formatter + "#format"]: [12, 1],
	[formatter + "#register-config"]: [2, 1],
	[formatter + "#[dtor]config"]: [1, 0],
	["cabi_post_" + formatter + "#format"]: [1, 0],
	["cabi_post_" + formatter + "#register-config"]: [1, 0],
	_initialize: [0, 0],
};

test("generates static bindings and initializes each adapter once", async () => {
	const fixture = await createFixture();
	const result = await generateBindings(fixture.config, {
		baseDir: fixture.root,
	});

	assert.equal(result.hostImports, false);
	assert.deepEqual(await readFile(join(fixture.outDir, "fixture.component.wasm")), fixture.component);
	assert.deepEqual(result.exports, ["format"]);
	assert.equal(result.initialize, "_initialize");
	for (const entry of ["factory", "web", "vite"]) {
		const source = await readFile(join(fixture.outDir, `fixture_${entry}.js`), "utf8");
		assert.match(source, /from "@wasm-fmt\/runtime"/);
	}
	const sourceAdapter = await import(pathToFileURL(join(fixture.root, "adapter.js")));
	assert.equal(sourceAdapter.getFactoryCalls(), 1);

	const nodeModule = await import(pathToFileURL(join(fixture.outDir, "fixture_node.js")));
	assert.equal(nodeModule.format("first"), "FIRST");
	assert.equal(nodeModule.format("second"), "SECOND");

	const adapter = await import(pathToFileURL(join(fixture.outDir, "fixture_binding.js")));
	assert.equal(adapter.getFactoryCalls(), 1);
	assert.equal(nodeModule.format, adapter.getLastFormat());

	const webModule = await import(pathToFileURL(join(fixture.outDir, "fixture_web.js")));
	assert.throws(() => webModule.format("before"), /WASM module has not been initialized/);
	webModule.initSync(fixture.wasm);
	assert.equal(webModule.format("web"), "WEB");
	assert.equal(adapter.getFactoryCalls(), 2);
	assert.equal(webModule.format, adapter.getLastFormat());

	const wasmTypes = await readFile(join(fixture.outDir, "fixture.wasm.d.ts"), "utf8");
	assert.ok(wasmTypes.includes(`as "${formatter}#format"`));
	assert.match(wasmTypes, /p11: number/);
	assert.match(wasmTypes, /_initialize\(\): void/);

	const copiedAsset = await readFile(join(fixture.outDir, "NOTICE"), "utf8");
	assert.equal(copiedAsset, "fixture asset");
});

test("every emitted binding has a checked destination before cleanup", async () => {
	const { config, root, outDir } = await createFixture();
	const generate = (options) => generateBindings({ ...config, ...options }, { baseDir: root });
	const { files } = await generate({});
	const sentinel = join(outDir, "keep");
	await writeFile(sentinel, "untouched");
	for (const file of files) {
		const to = relative(outDir, file);
		await assert.rejects(generate({ assets: ["NOTICE", { from: "NOTICE", to }] }), /destination collision/);
	}
	await assert.rejects(
		generate({ assets: [{ from: "NOTICE", to: "fixture_node.js/nested" }] }),
		/destination contains another output/,
	);
	await assert.rejects(generate({ outDir: root + "/." }), /strict descendant/);
	assert.equal(await readFile(sentinel, "utf8"), "untouched");
});

test("rejects unsupported imports and missing canonical exports", async (context) => {
	const imported = await createFixture({ imports: true });
	await context.test("imports", async () => {
		await assert.rejects(generateBindings(imported.config, { baseDir: imported.root }), /unsupported or duplicate import env\/host/);
	});

	const incomplete = await createFixture({ omit: "cabi_realloc" });
	await context.test("missing core export", async () => {
		await assert.rejects(
			generateBindings(incomplete.config, { baseDir: incomplete.root }),
			/missing canonical ABI export cabi_realloc/,
		);
	});

	const endpointLess = await createFixture({ omit: formatter + "#format" });
	await context.test("missing formatter endpoint", async () => {
		await assert.rejects(
			generateBindings(endpointLess.config, { baseDir: endpointLess.root }),
			/missing canonical ABI export .*#format/,
		);
	});
});

test("validates inferred API names and destructive output settings", async () => {
	const declaredFixture = await createFixture();
	await assert.rejects(
		generateBindings(
			{
				...declaredFixture.config,
				exports: ["format"],
			},
			{ baseDir: declaredFixture.root },
		),
		/exports are inferred from adapter\.create\(wasm\)/,
	);

	for (const name of ["default", "initAsync", "__bridge_api"]) {
		const fixture = await createFixture();
		await writeFile(
			join(fixture.root, "adapter.js"),
			`export default {
	create() {
		return { ${JSON.stringify(name)}() {} };
	},
};
`,
		);
		await assert.rejects(
			generateBindings(fixture.config, { baseDir: fixture.root }),
			/invalid formatter adapter API export/,
		);
	}

	const fixture = await createFixture();
	await assert.rejects(
		generateBindings(
			{
				...fixture.config,
				outDir: ".",
				clean: true,
			},
			{ baseDir: fixture.root },
		),
		/strict descendant/,
	);

	await assert.rejects(
		generateBindings(
			{
				...fixture.config,
				clean: "yes",
			},
			{ baseDir: fixture.root },
		),
		/clean must be a boolean/,
	);
});

test("rejects invalid adapters and destructive output collisions", async (context) => {
	await context.test("adapter without a default create method", async () => {
		const fixture = await createFixture();
		await writeFile(join(fixture.root, "adapter.js"), "export const value = 1;\n");
		await assert.rejects(
			generateBindings(fixture.config, { baseDir: fixture.root }),
			/must default-export an object with create\(wasm\)/,
		);
	});

	await context.test("copied files with the same destination", async () => {
		const fixture = await createFixture();
		await assert.rejects(
			generateBindings(
				{
					...fixture.config,
					adapterFile: "fixture.wasm",
				},
				{ baseDir: fixture.root },
			),
			/output destination collision between wasmFile and adapterFile/,
		);
	});

	await context.test("source file overwritten by a generated target", async () => {
		const fixture = await createFixture();
		await mkdir(fixture.outDir);
		const adapterSource = join(fixture.outDir, "fixture_node.js");
		await writeFile(adapterSource, "export default { create() { return { format() {} }; } };\n");
		await assert.rejects(
			generateBindings(
				{
					...fixture.config,
					adapter: "pkg/fixture_node.js",
					adapterFile: "copied_binding.js",
					assets: [],
					clean: false,
					targets: ["node"],
				},
				{ baseDir: fixture.root },
			),
			/adapter source collides with generated output target node/,
		);
	});
});

test("rejects non-function adapter API values during generation", async () => {
	const fixture = await createFixture();
	await writeFile(
		join(fixture.root, "adapter.js"),
		`export default {
	create() {
		return { format: "not a function" };
	},
};
`,
	);
	await assert.rejects(
		generateBindings(fixture.config, { baseDir: fixture.root }),
		/formatter adapter API export format must be a function/,
	);
});

test("rejects a non-object or empty adapter API during generation", async (context) => {
	const fixture = await createFixture();
	await writeFile(
		join(fixture.root, "adapter.js"),
		`export default {
	create() {
		return null;
	},
};
`,
	);
	await context.test("non-object", async () => {
		await assert.rejects(
			generateBindings(fixture.config, { baseDir: fixture.root }),
			/create\(wasm\) must return an object/,
		);
	});

	const emptyFixture = await createFixture();
	await writeFile(join(emptyFixture.root, "adapter.js"), "export default { create() { return {}; } };\n");
	await context.test("empty object", async () => {
		await assert.rejects(
			generateBindings(emptyFixture.config, { baseDir: emptyFixture.root }),
			/must expose at least one enumerable function/,
		);
	});
});

test("CLI loads bridge.bindings.mjs by default", async () => {
	const fixture = await createFixture();
	const configPath = join(fixture.root, "bridge.bindings.mjs");
	await writeFile(
		configPath,
		`export default {
	name: "fixture",
	wasm: "fixture.wasm",
	adapter: "adapter.js",
	types: { main: "fixture.d.ts" },
	outDir: "cli-pkg",
	clean: true,
	targets: ["node"],
};
`,
	);

	const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
	const { stdout } = await execFileAsync(process.execPath, [cli], {
		cwd: fixture.root,
	});
	assert.match(stdout, /Generated 8 Bridge binding files/);
	const generated = await import(pathToFileURL(join(fixture.root, "cli-pkg", "fixture_node.js")));
	assert.equal(generated.format("cli"), "CLI");
});

/**
 * @typedef {object} FixtureOptions
 * @property {boolean} [imports]
 * @property {string} [omit]
 * @property {boolean} [hostImports]
 * @property {boolean} [badSignature]
 * @property {string} [badExport]
 * @property {boolean} [gc]
 * @property {string} [refParam]
 * @property {string} [refImportResult]
 */

/** @param {FixtureOptions} [options] */
async function createFixture(options = {}) {
	const root = await mkdtemp(join(tmpdir(), "wasm-fmt-bindgen-"));
	await mkdir(join(root, "node_modules/@wasm-fmt"), { recursive: true });
	await symlink(
		fileURLToPath(new URL("../", import.meta.resolve("@wasm-fmt/runtime"))),
		join(root, "node_modules/@wasm-fmt/runtime"),
	);
	const wasm = createWasm(options);
	// The builder checks full WIT conformance. Bindgen checks the embedded core section.
	const component = Buffer.from([0, 97, 115, 109, 13, 0, 1, 0, ...section(1, [...wasm])]);
	await writeFile(join(root, "fixture.component.wasm"), component);
	await writeFile(join(root, "fixture.wasm"), wasm);
	await writeFile(
		join(root, "adapter.js"),
		`// @ts-check

let factoryCalls = 0;
let lastFormat;
/** @type {import("@wasm-fmt/runtime").FormatterAdapter<typeof import("./fixture.d.ts")>} */
const adapter = {
	create() {
		factoryCalls += 1;
		lastFormat = function format(source) {
			return source.toUpperCase();
		};
		return { format: lastFormat };
	},
};
export default adapter;
export function getFactoryCalls() {
	return factoryCalls;
}
export function getLastFormat() {
	return lastFormat;
}
`,
	);
	await writeFile(join(root, "fixture.d.ts"), "export declare function format(source: string): string;\n");
	await writeFile(join(root, "NOTICE"), "fixture asset");

	return {
		root,
		outDir: join(root, "pkg"),
		wasm,
		component,
		config: {
			name: "fixture",
			wasm: "fixture.wasm",
			adapter: "adapter.js",
			types: {
				main: "fixture.d.ts",
			},
			assets: ["NOTICE"],
			outDir: "pkg",
			clean: true,
		},
	};
}

// One recursive group, followed by ordinary function types. The first
// Bridge import is the last member of the group and shares its index space.
const gcTypes = [
	[0x50, 0, 0x5f, 1, 0x78, 0], // (sub (struct (field i8)))
	[0x4f, 1, 0, 0x5f, 2, 0x78, 0, 0x77, 1], // (sub final 0 (struct (field i8) (field (mut i16))))
	[0x5e, 0x63, 3, 1], // (array (mut (ref null 3)))
	[0x5f, 1, 0x64, 2, 0], // (struct (field (ref 2)))
	[0x60, 3, 0x63, 0x80, 0, 0x64, 0x6a, 0x6e, 1, 0x6d], // (param (ref null 0) (ref array) anyref) (result eqref)
];

/** @param {FixtureOptions} options */
function createWasm(options) {
	const imports = [[`[export]${formatter}`, "[resource-new]config", 1, 1]];
	if (options.hostImports) imports.push([host, "format-embedded", options.badSignature ? 6 : 7, 0]);
	if (options.imports) imports.push(["env", "host", 0, 0]);
	const exports = Object.entries(signatures)
		.filter(([name]) => name !== options.omit)
		.map(([name, [params, results]]) => [name, params + Number(name === options.badExport), results]);
	const signature = (name, params, results) => {
		const args = Array(params).fill([0x7f]);
		const returns = Array(results).fill([0x7f]);
		if (name === options.refParam) args[0] = [0x63, 0];
		if (name === options.refImportResult) returns[0] = [0x63, 0];
		return [0x60, ...vector(args), ...vector(returns)];
	};
	const types = [
		...imports.map(([, name, params, results]) => signature(name, params, results)),
		...exports.map(([name, params, results]) => signature(name, params, results)),
	];
	const firstType = options.gc ? gcTypes.length : 0;
	if (options.gc) types[0] = [0x4e, ...vector([...gcTypes, types[0]])];
	const imported = imports.map(([module, name], i) => [...nameBytes(module), ...nameBytes(name), 0, firstType + i]);
	const bodies = exports.map(([, , results]) => {
		const body = [0, ...(results ? [0x41, 0] : []), 0x0b];
		return [...encodeU32(body.length), ...body];
	});
	return Uint8Array.from([
		0, 97, 115, 109, 1, 0, 0, 0,
		...section(1, vector(types)),
		...section(2, vector(imported)),
		...section(3, vector(exports.map((_, i) => [firstType + i + imports.length]))),
		...section(5, vector([[0, 1]])),
		...section(7, vector([
			[...nameBytes("memory"), 2, 0],
			...exports.map(([name], i) => [...nameBytes(name), 0, i + imports.length]),
		])),
		...section(10, vector(bodies)),
	]);
}

/**
 * @param {number} id
 * @param {number[]} payload
 */
function section(id, payload) {
	return [id, ...encodeU32(payload.length), ...payload];
}

/**
 * @param {number[][]} values
 */
function vector(values) {
	return [...encodeU32(values.length), ...values.flat()];
}

/**
 * @param {string} value
 */
function nameBytes(value) {
	const bytes = new TextEncoder().encode(value);
	return [...encodeU32(bytes.length), ...bytes];
}

/**
 * @param {number} value
 */
function encodeU32(value) {
	const bytes = [];
	let remaining = value >>> 0;
	do {
		let byte = remaining & 0x7f;
		remaining >>>= 7;
		if (remaining !== 0) {
			byte |= 0x80;
		}
		bytes.push(byte);
	} while (remaining !== 0);
	return bytes;
}

for (const target of ["web", "vite"]) {
	test(`${target} shares initialization, rejects sync races, and retries failures`, async () => {
		const fixture = await createFixture();
		await generateBindings(fixture.config, { baseDir: fixture.root });
		const url = pathToFileURL(await realpath(join(fixture.outDir, `fixture_${target}.js`)));
		const loaderPath = join(fixture.outDir, "vite-loader.js");
		await writeFile(
			loaderPath,
			`
let input;
export function setInput(value) { input = value; }
export default async function load(imports) {
	const bytes = await input;
	return new WebAssembly.Instance(new WebAssembly.Module(bytes), imports);
}
`,
		);
		const loaderUrl = pathToFileURL(await realpath(loaderPath));
		const loader = await import(loaderUrl);
		// Exercise the generated Vite module with the documented ?init contract.
		const hook = registerHooks({
			resolve(specifier, context, nextResolve) {
				if (context.parentURL === url.href && specifier === "./fixture.wasm?init") {
					return { url: loaderUrl.href, shortCircuit: true };
				}
				return nextResolve(specifier, context);
			},
		});
		try {
			const module = await import(url);
			const start = (input) => {
				if (target === "web") return module.default(input);
				loader.setInput(input);
				return module.default();
			};
			await assert.rejects(start(new Uint8Array()), WebAssembly.CompileError);
			assert.throws(() => module.format("before"), /not been initialized/);
			const deferred = Promise.withResolvers();
			const first = start(deferred.promise);
			const second = target === "web" ? module.default(fixture.wasm) : module.default();
			assert.equal(first, second);
			assert.throws(() => module.initSync(fixture.wasm), /already in progress/);
			deferred.resolve(fixture.wasm);
			const wasm = await first;
			assert.equal(await second, wasm);
			assert.equal(module.initSync(fixture.wasm), wasm);
			assert.equal(await module.default(), wasm);
			assert.equal(module.format("ready"), "READY");
			const adapter = await import(pathToFileURL(join(fixture.outDir, "fixture_binding.js")));
			assert.equal(adapter.getFactoryCalls(), 1);
			if (target === "vite") {
				await assert.rejects(module.default(fixture.wasm), /takes no arguments/);
				const types = await readFile(join(fixture.outDir, "fixture_vite.d.ts"), "utf8");
				assert.match(types, /initAsync\(\): Promise<InitOutput>/);
				assert.doesNotMatch(types, /input\?:/);
			}
		} finally {
			hook.deregister();
		}
	});
}

test("rejects symlink output ancestors and files before cleaning or overwriting", async () => {
	const fixture = await createFixture();
	const outside = await mkdtemp(join(tmpdir(), "bindgen-external-"));
	await mkdir(join(outside, "pkg"));
	const sentinel = join(outside, "pkg", "sentinel");
	await writeFile(sentinel, "preserve");
	await symlink(outside, join(fixture.root, "alias"));
	await assert.rejects(
		generateBindings({ ...fixture.config, outDir: "alias/pkg" }, { baseDir: fixture.root }),
		/output path must not contain symbolic links/,
	);
	assert.equal(await readFile(sentinel, "utf8"), "preserve");
	await mkdir(fixture.outDir);
	await symlink(sentinel, join(fixture.outDir, "fixture_node.js"));
	await assert.rejects(
		generateBindings({ ...fixture.config, clean: false }, { baseDir: fixture.root }),
		/output path must not contain symbolic links/,
	);
	assert.equal(await readFile(sentinel, "utf8"), "preserve");
});

test("rejects symlinks nested in copied directory assets", async () => {
	const fixture = await createFixture();
	await mkdir(join(fixture.root, "assets"));
	await symlink(join(fixture.root, "NOTICE"), join(fixture.root, "assets", "link"));
	await assert.rejects(
		generateBindings({ ...fixture.config, assets: ["assets"] }, { baseDir: fixture.root }),
		/source assets must not contain symbolic links/,
	);
});

test("rejects unsafe filenames including inferred Wasm filenames before writing", async () => {
	const fixture = await createFixture();
	for (const filename of ['bad"name.wasm', "bad#name.wasm", "bad?name.wasm", "bad\\name.wasm", "bad\nname.wasm"]) {
		for (const field of ["wasmFile", "adapterFile"]) {
			await assert.rejects(
				generateBindings({ ...fixture.config, [field]: filename }, { baseDir: fixture.root }),
				/portable file name/,
			);
		}
		await assert.rejects(
			generateBindings(
				{ ...fixture.config, types: { ...fixture.config.types, mainFile: filename } },
				{ baseDir: fixture.root },
			),
			/portable file name/,
		);
	}
	await assert.rejects(
		generateBindings({ ...fixture.config, wasm: 'bad"name.wasm' }, { baseDir: fixture.root }),
		/portable file name/,
	);
});

test("the companion component participates in all path checks", async () => {
	const fixture = await createFixture();
	const generate = (config) => generateBindings({ ...fixture.config, ...config }, { baseDir: fixture.root });
	await assert.rejects(generate({ adapterFile: "fixture.component.wasm" }), /destination collision/);
	const sidecar = join(fixture.root, "fixture.component.wasm");
	await rename(sidecar, sidecar + ".original");
	await symlink(sidecar + ".original", sidecar);
	await assert.rejects(generate({}), /symbolic link/);
});

test("generated Wasm import entries execute under Node's ESM integration", async () => {
	const fixture = await createFixture();
	await generateBindings(fixture.config, { baseDir: fixture.root });
	for (const file of ["fixture.js", "fixture_esm.js"]) {
		const module = await import(pathToFileURL(join(fixture.outDir, file)));
		assert.equal(module.format("import"), "IMPORT");
	}
});

test("host imports use explicit instances and source-phase bundler loading", async () => {
	const fixture = await createFixture({ hostImports: true });
	await generateBindings(fixture.config, { baseDir: fixture.root });
	const bundler = await readFile(join(fixture.outDir, "fixture.js"), "utf8");
	assert.match(bundler, /import source __bridge_module/);
	assert.doesNotMatch(bundler, /fetch\(/);
	const node = await import(pathToFileURL(join(fixture.outDir, "fixture_node.js")));
	assert.equal(node.format("host"), "HOST");
	const web = await import(pathToFileURL(join(fixture.outDir, "fixture_web.js")));
	await web.default(fixture.wasm);
	assert.equal(web.format("host"), "HOST");
	const invalid = await createFixture({ hostImports: true, badSignature: true });
	await assert.rejects(
		generateBindings(invalid.config, { baseDir: invalid.root }),
		/invalid .*format-embedded signature/,
	);
});

test("resolves Bridge signatures inside and after a WasmGC recursive group", async () => {
	const { config, root, outDir } = await createFixture({ gc: true, hostImports: true });
	const result = await generateBindings(config, { baseDir: root });
	assert.equal(result.initialize, "_initialize");
	assert.equal(result.hostImports, true);
	const api = await import(pathToFileURL(join(outDir, "fixture_node.js")));
	assert.equal(api.format("gc"), "GC");
});

test("rejects typed references in Bridge imports and exports even with the expected arity", async () => {
	const resource = "[resource-new]config";
	const format = formatter + "#format";
	for (const [options, name] of [
		[{ refParam: resource }, `[export]${formatter}/${resource}`],
		[{ refImportResult: resource }, `[export]${formatter}/${resource}`],
		[{ refParam: format }, format],
	]) {
		const { config, root, outDir } = await createFixture({ gc: true, ...options });
		await assert.rejects(generateBindings(config, { baseDir: root }), { message: `invalid ${name} signature` });
		await assert.rejects(readFile(join(outDir, "fixture_node.js")), { code: "ENOENT" });
	}
});

test("rejects incorrect core, endpoint, and initializer signatures before writing", async () => {
	for (const name of Object.keys(signatures)) {
		const fixture = await createFixture({ badExport: name });
		await assert.rejects(
			generateBindings(fixture.config, { baseDir: fixture.root }),
			{ message: `invalid ${name} signature` },
		);
		await assert.rejects(readFile(join(fixture.outDir, "fixture_node.js")), { code: "ENOENT" });
	}
});

test("API exports do not shadow loader globals in static or live bindings", async () => {
	const fixture = await createFixture();
	const names = ["WebAssembly", "URL", "Promise", "TypeError", "Object", "fetch", "Response", "Request"];
	await writeFile(
		join(fixture.root, "adapter.js"),
		`export default { create() { return { ${names.map((name) => `${name}: () => ${JSON.stringify(name)}`).join(",")} }; } };`,
	);
	await generateBindings(fixture.config, { baseDir: fixture.root });
	for (const file of ["fixture_node.js", "fixture_esm.js", "fixture.js", "fixture_web.js"]) {
		const api = await import(pathToFileURL(join(fixture.outDir, file)));
		if (api.default) await api.default(fixture.wasm);
		for (const name of names) assert.equal(api[name](), name);
	}
	const { createFormatter } = await import(pathToFileURL(join(fixture.outDir, "fixture_factory.js")));
	const api = createFormatter(fixture.wasm);
	for (const name of names) assert.equal(api[name](), name);
});
