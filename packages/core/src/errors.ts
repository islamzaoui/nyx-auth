import type { AdapterErrorCode } from "./adapter/error";
import { AdapterError } from "./adapter/error";

/**
 * The reason a {@link NyxError} was thrown.
 *
 * - `USER_ALREADY_EXISTS`: another user already has one of the unique
 *   attributes, e.g. the email is taken.
 * - `USER_NOT_FOUND`: the user to create a session for does not exist.
 * - `USER_IN_USE`: the user cannot be deleted because other records still
 *   depend on it.
 * - `FIELD_NOT_UNIQUE`: a user, or a row of a plugin's table, was looked up by a
 *   field that is not unique, which is a mistake in the code. The `cause` names
 *   the field.
 * - `ACCESS_TOKENS_DISABLED`: an access token method was called without
 *   configuring `session.accessToken`, which is a mistake in the code.
 * - `JWT_ERROR`: a JWT was rejected, or the key to sign and verify them is
 *   unsuitable. The `cause` is a `JWTError` with the reason.
 * - `PLUGIN_ERROR`: a plugin failed. The `cause` is a `NyxPluginError` with the
 *   plugin and the reason.
 * - `ADAPTER_ERROR`: the adapter failed for any other reason, e.g. the
 *   database is unreachable.
 * - `UNEXPECTED_ERROR`: something other than the adapter failed, e.g. an
 *   attribute mapper threw.
 */
export type NyxErrorCode =
	| "USER_ALREADY_EXISTS"
	| "USER_NOT_FOUND"
	| "USER_IN_USE"
	| "FIELD_NOT_UNIQUE"
	| "ACCESS_TOKENS_DISABLED"
	| "JWT_ERROR"
	| "PLUGIN_ERROR"
	| "ADAPTER_ERROR"
	| "UNEXPECTED_ERROR";

const MESSAGES: Record<NyxErrorCode, string> = {
	USER_ALREADY_EXISTS: "A user with the same unique attributes already exists",
	USER_NOT_FOUND: "The user does not exist",
	USER_IN_USE: "The user cannot be deleted because other records depend on it",
	FIELD_NOT_UNIQUE: "Rows can only be looked up by a unique field",
	ACCESS_TOKENS_DISABLED: "Access tokens are not configured, set the session.accessToken option",
	JWT_ERROR: "The JWT or its key is invalid",
	PLUGIN_ERROR: "A plugin failed to complete the operation",
	ADAPTER_ERROR: "The adapter failed to complete the operation",
	UNEXPECTED_ERROR: "An unexpected error occurred",
};

/**
 * Error thrown by every method of `nyx.session.*`, `nyx.user.*` and `nyx.auth.*` on failure.
 *
 * Check {@link NyxError.code} or use {@link NyxError.is} to find out what went
 * wrong, and inspect the original error via {@link Error.cause}.
 */
export class NyxError extends Error {
	override readonly name = "NyxError";
	/** The reason the operation failed. */
	readonly code: NyxErrorCode;

	constructor(opt: { code: NyxErrorCode; cause?: unknown }) {
		super(MESSAGES[opt.code], { cause: opt.cause });
		this.code = opt.code;
	}

	/**
	 * Checks whether a caught value is a `NyxError` with the given code.
	 *
	 * ### Example
	 *
	 * ```ts
	 * try {
	 * 	await nyx.user.create({ email, passwordHash });
	 * } catch (error) {
	 * 	if (NyxError.is("USER_ALREADY_EXISTS", error)) {
	 * 		// the email is already taken
	 * 	}
	 * }
	 * ```
	 *
	 * @param code - The code to check for.
	 * @param error - The caught value.
	 * @returns `true` if `error` is a `NyxError` with that code, `false` otherwise.
	 */
	static is<Code extends NyxErrorCode>(code: Code, error: unknown): error is NyxError & { readonly code: Code } {
		return error instanceof NyxError && error.code === code;
	}
}

/**
 * Wraps a caught error. A `NyxError` is returned as is.
 *
 * @param cause - The caught value.
 * @param codes - What the adapter's error codes mean for the operation that
 * failed. Codes left out become `ADAPTER_ERROR`.
 */
export function toNyxError(cause: unknown, codes: Partial<Record<AdapterErrorCode, NyxErrorCode>> = {}): NyxError {
	if (cause instanceof NyxError) return cause;
	if (cause instanceof AdapterError) return new NyxError({ code: codes[cause.code] ?? "ADAPTER_ERROR", cause });
	return new NyxError({ code: "UNEXPECTED_ERROR", cause });
}
