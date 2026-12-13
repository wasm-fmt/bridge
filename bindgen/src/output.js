import { cp, lstat, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { isInside } from "./config.js";
import { bindingFiles } from "./render.js";

/** @typedef {ReturnType<typeof import("./config.js").normalizeConfig>} Config */

/** @param {Config} config */
export async function planOutput(config) {
	const outputs = [...config.copies, ...bindingFiles(config)].map((file) => ({
		...file,
		path: resolve(config.outDir, file.to),
	}));
	const { destinations, parents } = indexOutputs(config, outputs);
	for (const path of destinations.keys()) await rejectOutputSymlink(path);
	for (const path of parents.keys()) await rejectOutputSymlink(path);

	const base = await realpath(config.baseDir);
	const canonicalOutput = resolve(base, relative(config.baseDir, config.outDir));
	for (const input of outputs) {
		if (!("from" in input)) continue;
		const info = await rejectSourceSymlinks(input.from);
		if (config.clean && isInside(canonicalOutput, await realpath(input.from))) {
			throw new Error(`cannot clean output directory containing source asset ${input.from}`);
		}
		if (input.requireFile && !info.isFile()) {
			throw new TypeError(`${input.field} must be a file: ${input.from}`);
		}
		const collision = destinations.get(input.from);
		if (collision && collision !== input) {
			throw new Error(`${input.field} source collides with generated output ${collision.label}: ${input.from}`);
		}
		if (info.isDirectory() && (parents.has(input.from) || isInside(input.from, config.baseDir))) {
			throw new Error(`${input.field} source directory contains output: ${input.from}`);
		}
	}
	return outputs;
}

// A copied directory owns its entire subtree. No other output can be a child
// of a planned destination, regardless of the order in which they were added.
function indexOutputs(config, outputs) {
	const destinations = new Map();
	const parents = new Set();
	for (const output of outputs) {
		const { path, label } = output;
		if (path === config.outDir || !isInside(config.outDir, path)) {
			throw new Error(`${label} must stay within the output directory`);
		}
		const previous = destinations.get(path);
		if (previous) {
			throw new Error(`output destination collision between ${previous.label} and ${label}: ${path}`);
		}
		destinations.set(path, output);
		let parent = dirname(path);
		while (parent !== config.baseDir && !parents.has(parent)) {
			parents.add(parent);
			parent = dirname(parent);
		}
	}
	for (const parent of parents) {
		if (destinations.has(parent)) throw new Error(`output destination contains another output: ${parent}`);
	}
	return { destinations, parents };
}

async function rejectOutputSymlink(path) {
	try {
		const info = await lstat(path);
		if (info.isSymbolicLink()) throw new Error(`output path must not contain symbolic links: ${path}`);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
}

/** @param {string} path */
async function rejectSourceSymlinks(path) {
	const info = await lstat(path);
	if (info.isSymbolicLink()) throw new Error(`source assets must not contain symbolic links: ${path}`);
	if (info.isDirectory()) {
		for (const entry of await readdir(path)) {
			await rejectSourceSymlinks(join(path, entry));
		}
	}
	return info;
}

/** Write exactly the files whose paths were checked in planOutput. */
export async function writeOutput(config, outputs, options) {
	if (config.clean) await rm(config.outDir, { recursive: true, force: true });

	const files = [];
	for (const output of outputs) {
		if ("from" in output && output.from === output.path) continue;
		await mkdir(dirname(output.path), { recursive: true });
		if ("from" in output) {
			await cp(output.from, output.path, { recursive: !output.requireFile, force: true });
		} else {
			await writeFile(output.path, output.render(options));
		}
		files.push(output.path);
	}
	return files;
}
