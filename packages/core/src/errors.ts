import type { Adapter } from "./adapter";

/**
 * The codes a {@link NyxError} can carry.
 *
 * - `INVALID_OPTIONS`: the `Nyx` constructor received an invalid option.
 * - `INVALID_TIME_SPAN`: a `TimeSpan` was created with a value that cannot be represented.
 */
export type NyxErrorCode = "INVALID_OPTIONS" | "INVALID_TIME_SPAN";

/**
 * The codes an {@link AdapterError} can carry.
 *
 * - `INVALID_OPTIONS`: an adapter was constructed with invalid options.
 * - `INVALID_UNIQUE_KEY`: an adapter was asked to look a user up by an attribute
 *   that is not a unique, non-primary column.
 * - `INSERT_NOT_RETURNED`: an adapter inserted a row but could not read it back.
 *
 * Database errors thrown by an {@link Adapter} are not wrapped in an
 * `AdapterError` and keep their original type.
 */
export type AdapterErrorCode = "INVALID_OPTIONS" | "INVALID_UNIQUE_KEY" | "INSERT_NOT_RETURNED";

/**
 * An error thrown by nyx-auth itself, such as invalid configuration.
 *
 * Narrow on `code` to handle a specific failure:
 *
 * ```ts
 * try {
 * 	new Nyx({ ... });
 * } catch (error) {
 * 	if (error instanceof NyxError && error.code === "INVALID_OPTIONS") {
 * 		// fix the configuration
 * 	}
 * }
 * ```
 */
export class NyxError extends Error {
	override readonly name = "NyxError";
	/** What kind of failure this is. */
	readonly code: NyxErrorCode;

	constructor(code: NyxErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

/**
 * An error thrown by an {@link Adapter} for a failure it detects itself, such
 * as invalid adapter options, an invalid lookup key, or an inserted row that
 * cannot be read back. Adapters throw `AdapterError` for such failures —
 * never a {@link NyxError}, which is reserved for nyx-auth itself.
 *
 * Database errors are not wrapped in an `AdapterError`: an adapter lets the
 * underlying database/driver error propagate unchanged.
 *
 * Narrow on `code` to handle a specific failure:
 *
 * ```ts
 * try {
 * 	await nyx.user.getBy(key, value);
 * } catch (error) {
 * 	if (error instanceof AdapterError && error.code === "INVALID_UNIQUE_KEY") {
 * 		// the key is not a unique attribute
 * 	}
 * }
 * ```
 */
export class AdapterError extends Error {
	override readonly name = "AdapterError";
	/** What kind of failure this is. */
	readonly code: AdapterErrorCode;

	constructor(code: AdapterErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}
