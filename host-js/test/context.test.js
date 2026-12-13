import assert from "node:assert/strict";
import test from "node:test";
import { createFormatterContext } from "@wasm-fmt/runtime";

test("context isolates registrations, matches names first, and rejects cycles", () => {
	const context = createFormatterContext();
	context.addFormatter({ extensions: ["PY"], format: ({ source }) => source.toUpperCase() });
	context.addFormatter({ fileNames: ["special.py"], format: () => "special" });
	context.addFormatter({
		extensions: ["md"],
		format: ({ source, onFormatEmbedded }) => onFormatEmbedded({ filename: "x.py", source }),
	});
	assert.equal(context.format({ filename: "X.MD", source: "abc" }), "ABC");
	assert.equal(context.format({ filename: "dir\\special.py", source: "abc" }), "special");
	assert.throws(() => context.addFormatter({ extensions: ["py"], format: () => "" }), /duplicate/);
	assert.throws(() => createFormatterContext().format({ filename: "x.py", source: "a" }), /no formatter/);
	context.addFormatter({
		extensions: ["loop"],
		format: ({ source, onFormatEmbedded }) => onFormatEmbedded({ filename: "x.loop", source }),
	});
	assert.throws(() => context.format({ filename: "x.loop", source: "x" }), /cyclic/);
	assert.equal(context.format({ filename: "x.py", source: "ok" }), "OK");
});
