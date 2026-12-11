/**
 * The codes a {@link NyxError} can carry.
 *
 * - `INVALID_OPTIONS`: the `Nyx` constructor received an invalid option.
 * - `INVALID_TIME_SPAN`: a `TimeSpan` was created with a value that cannot be represented.
 *
 * Errors thrown by an {@link Adapter} are not wrapped and keep their original type.
 */
export type NyxErrorCode = "INVALID_OPTIONS" | "INVALID_TIME_SPAN";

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
