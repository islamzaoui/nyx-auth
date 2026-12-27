/**
 * The `cause` of a `NyxError` with the code `PLUGIN_ERROR`: tells which plugin
 * failed and why.
 *
 * Plugins throw it wrapped:
 *
 * ```ts
 * throw new NyxError({ code: "PLUGIN_ERROR", cause: new NyxPluginError({ plugin: "password", code: "HASHER_FAILED", cause }) });
 * ```
 */
export class NyxPluginError extends Error {
	override readonly name = "NyxPluginError";
	/** The id of the plugin that failed. */
	readonly plugin: string;
	/**
	 * The reason: one of the codes documented by the plugin, or one of these when
	 * thrown by `new Nyx`:
	 *
	 * - `DUPLICATE_ID`: two plugins have the same id.
	 * - `MISSING_TABLE`: the adapter doesn't have a table the plugin needs.
	 * - `RESERVED_TABLE`: the plugin asked for the users or sessions table.
	 */
	readonly code: string;

	constructor(opt: { plugin: string; code: string; message?: string; cause?: unknown }) {
		super(opt.message ?? `Plugin "${opt.plugin}" failed with ${opt.code}`, { cause: opt.cause });
		this.plugin = opt.plugin;
		this.code = opt.code;
	}
}
