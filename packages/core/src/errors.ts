import type { AdapterErrorCode } from "./adapter";
import { AdapterError } from "./adapter";

/**
 * The reason a {@link NyxError} was thrown.
 *
 * - `UNIQUE_VIOLATION`: a unique column already holds the value, e.g. the
 *   email is taken.
 * - `FOREIGN_KEY_VIOLATION`: a referenced row does not exist or is still in
 *   use, e.g. creating a session for an unknown user.
 * - `DATABASE_ERROR`: the database operation failed for any other reason.
 * - `UNEXPECTED_ERROR`: something other than the database failed, e.g. an
 *   attribute mapper threw.
 */
export type NyxErrorCode = AdapterErrorCode | "UNEXPECTED_ERROR";

const MESSAGES: Record<NyxErrorCode, string> = {
	UNIQUE_VIOLATION: "A unique constraint was violated",
	FOREIGN_KEY_VIOLATION: "A foreign key constraint was violated",
	DATABASE_ERROR: "A database operation failed",
	UNEXPECTED_ERROR: "An unexpected error occurred",
};

/**
 * Error thrown by every method of `nyx.session.*` and `nyx.user.*` on failure.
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
	 * 	if (NyxError.is("UNIQUE_VIOLATION", error)) {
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

/** Wraps a caught error, keeping the code reported by the adapter. A `NyxError` is returned as is. */
export function toNyxError(cause: unknown): NyxError {
	if (cause instanceof NyxError) return cause;
	return new NyxError({ code: cause instanceof AdapterError ? cause.code : "UNEXPECTED_ERROR", cause });
}
