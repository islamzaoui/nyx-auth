import type { Adapter } from "./adapter";

/**
 * The codes a {@link NyxError} can carry.
 *
 * - `INVALID_OPTIONS`: the `Nyx` constructor received an invalid option.
 * - `INVALID_TIME_SPAN`: a `TimeSpan` was created with a value that cannot be represented.
 * - `UNIQUE_VIOLATION`: creating or updating a user violated a unique constraint,
 *   such as a username or email that is already taken. The original error is the `cause`,
 *   and `fields` / `constraint` say which constraint it was when the database reports it.
 * - `ID_COLLISION`: creating a user failed because the generated id is already in use
 *   (the primary key collided). Unlike `UNIQUE_VIOLATION` this is retryable with a fresh id.
 * - `USER_NOT_FOUND`: a session was created for a user that does not exist.
 */
export type NyxErrorCode = "INVALID_OPTIONS" | "INVALID_TIME_SPAN" | "UNIQUE_VIOLATION" | "ID_COLLISION" | "USER_NOT_FOUND";

/**
 * The codes an {@link AdapterError} can carry.
 *
 * - `INVALID_OPTIONS`: an adapter was constructed with invalid options.
 * - `INVALID_UNIQUE_KEY`: an adapter was asked to look a user up by an attribute
 *   that is not a unique, non-primary column.
 * - `INSERT_NOT_RETURNED`: an adapter inserted a row but could not read it back.
 * - `UNIQUE_VIOLATION`: a user insert or update violated a unique constraint.
 *   The database error is the `cause`.
 * - `ID_COLLISION`: a user insert violated the primary key (the id is already in use).
 * - `FOREIGN_KEY_VIOLATION`: a session insert referenced a user that does not exist.
 *   The database error is the `cause`.
 *
 * Other database errors thrown by an {@link Adapter} are not wrapped in an
 * `AdapterError` and keep their original type.
 */
export type AdapterErrorCode =
	| "INVALID_OPTIONS"
	| "INVALID_UNIQUE_KEY"
	| "INSERT_NOT_RETURNED"
	| "UNIQUE_VIOLATION"
	| "ID_COLLISION"
	| "FOREIGN_KEY_VIOLATION";

/**
 * Details about the constraint behind a `UNIQUE_VIOLATION`, as far as the
 * database reports them. Every field is optional because what is available
 * differs per database: PostgreSQL reports both, SQLite only the columns and
 * MySQL only the key name.
 */
export interface ConstraintDetails {
	/** The attribute names (property names of the table columns) that collided, e.g. `["email"]`. */
	fields?: string[];
	/** The name of the violated constraint or key, as reported by the database. */
	constraint?: string;
}

const NYX_ERROR_BRAND = Symbol.for("nyx-auth.NyxError");
const ADAPTER_ERROR_BRAND = Symbol.for("nyx-auth.AdapterError");

/**
 * An error thrown by nyx-auth itself, such as invalid configuration.
 *
 * Narrow on `code` to handle a specific failure. Prefer `NyxError.is(error)`
 * over `instanceof`: it also recognizes errors from another copy of this package.
 *
 * ```ts
 * try {
 * 	new Nyx({ ... });
 * } catch (error) {
 * 	if (NyxError.is(error) && error.code === "INVALID_OPTIONS") {
 * 		// fix the configuration
 * 	}
 * }
 * ```
 */
export class NyxError extends Error {
	override readonly name = "NyxError";
	/** What kind of failure this is. */
	readonly code: NyxErrorCode;
	/** For `UNIQUE_VIOLATION`: the attributes that collided, when the database reports them. */
	readonly fields?: string[];
	/** For `UNIQUE_VIOLATION`: the violated constraint or key name, when the database reports it. */
	readonly constraint?: string;

	constructor(code: NyxErrorCode, message: string, options?: ErrorOptions & ConstraintDetails) {
		super(message, options);
		this.code = code;
		if (options?.fields) this.fields = options.fields;
		if (options?.constraint) this.constraint = options.constraint;
	}

	/**
	 * Returns whether `error` is a `NyxError`, even one created by another
	 * copy of this package, where `instanceof` fails (monorepos, bundled
	 * dependencies).
	 */
	static is(error: unknown): error is NyxError {
		return typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[NYX_ERROR_BRAND] === true;
	}
}
Object.defineProperty(NyxError.prototype, NYX_ERROR_BRAND, { value: true });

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
 * 	if (AdapterError.is(error) && error.code === "INVALID_UNIQUE_KEY") {
 * 		// the key is not a unique attribute
 * 	}
 * }
 * ```
 */
export class AdapterError extends Error {
	override readonly name = "AdapterError";
	/** What kind of failure this is. */
	readonly code: AdapterErrorCode;
	/** For `UNIQUE_VIOLATION`: the attributes that collided, when the database reports them. */
	readonly fields?: string[];
	/** For `UNIQUE_VIOLATION`: the violated constraint or key name, when the database reports it. */
	readonly constraint?: string;

	constructor(code: AdapterErrorCode, message: string, options?: ErrorOptions & ConstraintDetails) {
		super(message, options);
		this.code = code;
		if (options?.fields) this.fields = options.fields;
		if (options?.constraint) this.constraint = options.constraint;
	}

	/**
	 * Returns whether `error` is an `AdapterError`, even one created by
	 * another copy of this package, where `instanceof` fails (an adapter that
	 * bundles its own copy of core, monorepos).
	 */
	static is(error: unknown): error is AdapterError {
		return typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[ADAPTER_ERROR_BRAND] === true;
	}
}
Object.defineProperty(AdapterError.prototype, ADAPTER_ERROR_BRAND, { value: true });
