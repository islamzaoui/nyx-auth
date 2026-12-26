import type { Adapter } from "./adapter";

/**
 * The reason an {@link Adapter} operation failed.
 *
 * - `UNIQUE_VIOLATION`: a unique column already holds the value.
 * - `FOREIGN_KEY_VIOLATION`: a referenced row does not exist or is still in use.
 * - `FIELD_NOT_UNIQUE`: the field of a unique lookup is not a unique column.
 * - `DATABASE_ERROR`: any other failure.
 */
export type AdapterErrorCode = "UNIQUE_VIOLATION" | "FOREIGN_KEY_VIOLATION" | "FIELD_NOT_UNIQUE" | "DATABASE_ERROR";

/**
 * Error thrown by {@link Adapter} methods when a database operation fails.
 *
 * nyx-auth translates the `code` into the `NyxError` thrown to the
 * application. It defaults to `DATABASE_ERROR`. The original error is available via {@link Error.cause}.
 */
export class AdapterError extends Error {
	override readonly name = "AdapterError";
	/** The adapter method that failed. */
	readonly operation: string;
	/** The reason the operation failed. */
	readonly code: AdapterErrorCode;

	constructor(opt: { operation: string; code?: AdapterErrorCode; cause: unknown }) {
		super(`Adapter operation "${opt.operation}" failed`, {
			cause: opt.cause,
		});
		this.operation = opt.operation;
		this.code = opt.code ?? "DATABASE_ERROR";
	}
}
