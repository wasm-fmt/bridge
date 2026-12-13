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

declare const configHandleBrand: unique symbol;

/** An instance-local registered configuration handle, branded by formatter. */
export type ConfigHandle<Brand extends string = string> = symbol & {
	readonly [configHandleBrand]: Brand;
};

/** Formatter-owned adapter executed once for each instantiated Bridge guest. */
export interface FormatterAdapter<Api extends object> {
	/** Creates the public API bound directly to one instantiated Bridge guest. */
	create(wasm: BridgeExports, host: BridgeHost): Api;
}

export interface TextRange {
	readonly start: number;
	readonly end: number;
}

export interface EmbeddedFormatRequest {
	readonly filename: string;
	readonly source: string;
	readonly lineWidth?: number;
}

export type EmbeddedFormatter = (request: EmbeddedFormatRequest) => string | undefined;

export interface BridgeHost {
	readonly imports: WebAssembly.Imports;
	createRuntime(wasm: BridgeExports, options?: RuntimeOptions): FormatterRuntime;
}

/** Attach one host to each core instance. A trap retires its resources. */
export function createBridgeHost(): BridgeHost;

export interface FormatRequest {
	readonly source: string;
	readonly onFormatEmbedded?: EmbeddedFormatter;
	readonly filename?: string;
	readonly config?: unknown;
	readonly ranges?: readonly TextRange[];
}

export interface RuntimeOptions {
	encodeConfig?(config: unknown): Uint8Array;
}

export type FormatConfig = object | symbol;

export interface FormatterRuntime {
	format(source: string, filenameOrConfig?: string | FormatConfig, config?: unknown): string;
	formatRanges(
		source: string,
		ranges: readonly TextRange[],
		filenameOrConfig?: string | FormatConfig,
		config?: unknown,
	): string;
	invoke(request: FormatRequest): string;
	createConfig(config?: unknown): symbol;
	releaseConfig(handle: symbol): void;
}

export interface ContextFormatRequest extends EmbeddedFormatRequest {
	readonly onFormatEmbedded: EmbeddedFormatter;
}

export interface FormatterRegistration {
	readonly extensions?: readonly string[];
	readonly fileNames?: readonly string[];
	readonly format: (request: ContextFormatRequest) => string;
}

export interface FormatterContext {
	addFormatter(registration: FormatterRegistration): void;
	format(request: EmbeddedFormatRequest): string;
}

export function createFormatterContext(): FormatterContext;
