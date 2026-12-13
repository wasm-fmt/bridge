import type { FormatterRuntime, RuntimeOptions } from "./index.js";

export declare const FORMATTER: "wasm-fmt:bridge/formatter@0.2.0";
export declare const HOST: "wasm-fmt:bridge/host@0.2.0";

export interface BridgeExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	cabi_realloc(oldPtr: number, oldSize: number, align: number, size: number): number;
	"wasm-fmt:bridge/formatter@0.2.0#format"(...args: number[]): number;
	"wasm-fmt:bridge/formatter@0.2.0#register-config"(data: number, length: number): number;
	"wasm-fmt:bridge/formatter@0.2.0#[dtor]config"(rep: number): void;
	"cabi_post_wasm-fmt:bridge/formatter@0.2.0#format"(result: number): void;
	"cabi_post_wasm-fmt:bridge/formatter@0.2.0#register-config"(result: number): void;
}

export interface BridgeHost {
	readonly imports: WebAssembly.Imports;
	createRuntime(wasm: BridgeExports, options?: RuntimeOptions): FormatterRuntime;
}

export interface FormatterAdapter<Api extends object> {
	create(wasm: BridgeExports, host: BridgeHost): Api;
}

/** Create one isolated host for each instance of the canonical formatter core. */
export declare function createBridgeHost(): BridgeHost;
