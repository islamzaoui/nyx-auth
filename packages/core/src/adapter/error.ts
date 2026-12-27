import type { Adapter } from "./adapter";

/**
 * The reason an {@link Adapter} operation failed.
 *
 * - `UNIQUE_VIOLATION`: a unique column already holds the value.
 * - `FOREIGN_KEY_VIOLATION`: a referenced row does not exist or is still in use.
 * - `FIELD_NOT_UNIQUE`: the columns of a unique lookup are not a unique key.
 *   Thrown by nyx-auth itself, from what `describe` returns.
 * - `INVALID_QUERY`: nyx-auth or a plugin called a query with wrong arguments.
 * - `CONFLICT`: concurrent changes got in the way, e.g. with a deadlock, and
 *   nothing was saved. Adapters should try again before throwing it.
 * - `DATABASE_ERROR`: any other failure.
 */
export type AdapterErrorCode = "UNIQUE_VIOLATION" | "FOREIGN_KEY_VIOLATION" | "FIELD_NOT_UNIQUE" | "INVALID_QUERY" | "CONFLICT" | "DATABASE_ERROR";

/**
 * Error thrown by {@link Adapter} methods when a database operation fails.
 *
 * nyx-auth translates the `code` into the `NyxError` thrown to the
 * application. It defaults to `DATABASE_ERROR`. The original error is available via {@link Error.cause}.
 */
export class AdapterError extends Error {
	override readonly name = "AdapterError";
	/** The operation that failed, e.g. `users.insert`. */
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
