import { AdapterError, type DatabaseSession, type DatabaseUser, type SessionUpdate, type UserUpdate } from "@nyx-auth/core";
import { type Column, getColumns, getTableName, type Table } from "drizzle-orm";

type Row = Record<string, unknown>;

/**
 * Returns true when the session secret hash was stored as a binary column.
 *
 * nyx-auth compares hashes byte-wise, so a `secretHash` stored as TEXT (e.g.
 * base64 or hex) can never match. Reading such a row fails closed — the
 * session is treated as invalid, so an unauthenticated caller cannot
 * distinguish an existing session with a misconfigured hash column from a
 * missing session.
 */
export function isSecretHash(secretHash: unknown): secretHash is Uint8Array {
	return secretHash instanceof Uint8Array;
}

/**
 * Converts binary data some drivers return for BLOB columns (`ArrayBuffer`
 * or any `ArrayBufferView`, such as a `DataView`) to a `Uint8Array` view over
 * the same bytes. Any other value is returned unchanged, so strings and
 * numbers still fail closed.
 */
export function normalizeBinary(value: unknown): unknown {
	if (value instanceof Uint8Array) return value;
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	return value;
}

// Drizzle `columnType`s that hold binary data. `customType` columns are
// accepted too, since their storage cannot be inspected.
const BINARY_COLUMN_TYPE = /^(SQLiteBlobBuffer|PgBytea|MySqlBlob|MySqlBinary|MySqlVarBinary)$|Custom/;
const DATE_COLUMN_DATA_TYPE = /^object date$/;

/**
 * Checks that the base columns of a session table can hold what nyx-auth
 * writes: `secretHash` must be binary and `createdAt`/`lastVerifiedAt` must
 * map to `Date`. Without this a TEXT `secretHash` makes every session fail
 * closed with no error, which is very hard to debug.
 *
 * @throws {AdapterError} with code `INVALID_OPTIONS` listing every problem found.
 */
export function assertSessionTableColumns(sessionTable: Table): void {
	const columns = getColumns(sessionTable) as Record<string, Column | undefined>;
	const tableName = getTableName(sessionTable);
	const problems: string[] = [];

	const secretHash = columns.secretHash;
	if (secretHash && !BINARY_COLUMN_TYPE.test(secretHash.columnType)) {
		problems.push(`"secretHash" must be a binary column (blob/bytea/binary/varbinary), got ${secretHash.columnType}`);
	}
	for (const key of ["createdAt", "lastVerifiedAt"] as const) {
		const column = columns[key];
		if (column && !DATE_COLUMN_DATA_TYPE.test(column.dataType) && !column.columnType.includes("Custom")) {
			problems.push(`"${key}" must map to a Date (use a timestamp/datetime column in date mode), got ${column.columnType}`);
		}
	}

	if (problems.length > 0) {
		throw new AdapterError("INVALID_OPTIONS", `DrizzleAdapter: invalid sessions table "${tableName}": ${problems.join("; ")}`);
	}
}

/**
 * The parts of a drizzle table definition needed to find its unique columns.
 * Each dialect's `getTableConfig` returns a structure that fits this shape.
 */
export interface UniqueColumnsInput {
	/** The table's columns, keyed by attribute (property) name. */
	columns: Record<string, { name: string; primary: boolean; isUnique: boolean }>;
	indexes: { config: { unique?: boolean; where?: unknown; columns: unknown[] } }[];
	uniqueConstraints: { columns: { name: string }[] }[];
}

/**
 * Returns the attribute names that can be looked up by a single value: non-primary
 * columns that have a `.unique()` constraint, or are the only column of a unique
 * index or unique constraint. Partial unique indexes and composite unique keys do
 * not count, since they do not make one column unique on its own.
 */
export function findUniqueAttributeKeys(input: UniqueColumnsInput): Set<string> {
	const uniqueColumnNames = new Set<string>();

	for (const index of input.indexes) {
		const { unique, where, columns } = index.config;
		const [only] = columns;
		if (unique && where === undefined && columns.length === 1 && hasName(only)) {
			uniqueColumnNames.add(only.name);
		}
	}
	for (const constraint of input.uniqueConstraints) {
		const [only] = constraint.columns;
		if (constraint.columns.length === 1 && only) {
			uniqueColumnNames.add(only.name);
		}
	}

	const keys = new Set<string>();
	for (const [key, column] of Object.entries(input.columns)) {
		if (!column.primary && (column.isUnique || uniqueColumnNames.has(column.name))) {
			keys.add(key);
		}
	}
	return keys;
}

function hasName(value: unknown): value is { name: string } {
	return typeof value === "object" && value !== null && "name" in value && typeof value.name === "string";
}

/**
 * Resolves the unique, non-primary columns of a user table once, keyed by
 * attribute name, so lookups do not re-read the table definition.
 */
export function uniqueUserColumns(userTable: Table, config: Omit<UniqueColumnsInput, "columns">): Map<string, Column> {
	const columns = getColumns(userTable) as Record<string, Column>;
	const keys = findUniqueAttributeKeys({ ...config, columns });
	return new Map([...keys].map((key) => [key, columns[key] as Column]));
}

/**
 * Returns the column for a unique attribute, or throws an {@link AdapterError}
 * with code `INVALID_UNIQUE_KEY` for any other key (the primary key included).
 */
export function resolveUniqueColumn(columns: Map<string, Column>, key: string): Column {
	const column = columns.get(key);
	if (!column) {
		throw new AdapterError("INVALID_UNIQUE_KEY", `DrizzleAdapter: "${key}" is not a unique, non-primary attribute of the users table`);
	}
	return column;
}

const UNIQUE_VIOLATION_CODES = new Set(["SQLITE_CONSTRAINT_UNIQUE", "SQLITE_CONSTRAINT_PRIMARYKEY", "23505", "ER_DUP_ENTRY"]);
// SQLite extended result codes: SQLITE_CONSTRAINT_UNIQUE and SQLITE_CONSTRAINT_PRIMARYKEY.
const SQLITE_UNIQUE_EXTENDED_CODES = new Set([2067, 1555]);
// MySQL ER_DUP_ENTRY, also reported by MySQL-compatible serverless drivers.
const MYSQL_DUP_ENTRY_ERRNO = 1062;
// Last resort for drivers that only expose a message (e.g. Cloudflare D1).
const UNIQUE_VIOLATION_MESSAGE = /UNIQUE constraint failed|Duplicate entry|duplicate key value violates unique constraint/i;

/**
 * Returns true when `error`, or any error in its `cause` chain (drizzle wraps
 * driver errors), is a unique constraint violation of SQLite, PostgreSQL or
 * MySQL.
 *
 * Recognizes the `code` of bun:sqlite, better-sqlite3, pg, postgres.js and
 * mysql2, the `extendedCode`/`errno` of libsql and MySQL-compatible drivers,
 * and falls back to the message for drivers that expose nothing else (D1).
 */
export function isUniqueViolation(error: unknown): boolean {
	for (let current = error; current instanceof Error; current = current.cause as unknown) {
		const { code, extendedCode, errno } = current as { code?: unknown; extendedCode?: unknown; errno?: unknown };
		if (typeof code === "string" && UNIQUE_VIOLATION_CODES.has(code)) return true;
		if (typeof extendedCode === "string" && UNIQUE_VIOLATION_CODES.has(extendedCode)) return true;
		if (typeof extendedCode === "number" && SQLITE_UNIQUE_EXTENDED_CODES.has(extendedCode)) return true;
		if (typeof errno === "number" && (errno === MYSQL_DUP_ENTRY_ERRNO || SQLITE_UNIQUE_EXTENDED_CODES.has(errno))) return true;
		if (UNIQUE_VIOLATION_MESSAGE.test(current.message)) return true;
	}
	return false;
}

/**
 * Runs a user write and awaits it and converts a unique constraint violation into an
 * {@link AdapterError} with code `UNIQUE_VIOLATION`, keeping the database
 * error as its `cause`. Any other error propagates unchanged.
 */
export async function guardUniqueViolation<T>(operation: () => PromiseLike<T> | T): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new AdapterError("UNIQUE_VIOLATION", "DrizzleAdapter: a unique constraint of the users table was violated", { cause: error });
		}
		throw error;
	}
}

/** The error thrown when an inserted row cannot be read back. */
export function insertNotReturned(entity: "session" | "user"): AdapterError {
	return new AdapterError("INSERT_NOT_RETURNED", `DrizzleAdapter: failed to read back the inserted ${entity}`);
}

/**
 * Builds the insert values of a session. The base columns are spread last, so
 * an attribute can never overwrite them.
 */
export function sessionInsertValues(session: DatabaseSession<object>): Row {
	return {
		...session.attributes,
		id: session.id,
		userId: session.userId,
		secretHash: session.secretHash,
		createdAt: session.createdAt,
		lastVerifiedAt: session.lastVerifiedAt,
	};
}

/**
 * Builds the insert values of a user. The `id` is spread last, so an
 * attribute can never overwrite it.
 */
export function userInsertValues(user: DatabaseUser<object>): Row {
	return { ...user.attributes, id: user.id };
}

/**
 * Builds the `SET` values of a session update, or `null` when there is
 * nothing to write. The immutable `id` and `userId` are never written, and
 * `undefined` fields are dropped.
 */
export function sessionUpdateValues(update: SessionUpdate): Row | null {
	const { id: _id, userId: _userId, ...attributes } = (update.attributes ?? {}) as Row;
	return definedValues({
		...attributes,
		secretHash: update.secretHash,
		createdAt: update.createdAt,
		lastVerifiedAt: update.lastVerifiedAt,
	});
}

/**
 * Builds the `SET` values of a user update, or `null` when there is nothing
 * to write. The immutable `id` is never written, and `undefined` fields are
 * dropped.
 */
export function userUpdateValues(update: UserUpdate): Row | null {
	const { id: _id, ...attributes } = (update.attributes ?? {}) as Row;
	return definedValues(attributes);
}

function definedValues(values: Row): Row | null {
	const entries = Object.entries(values).filter(([, value]) => value !== undefined);
	return entries.length > 0 ? Object.fromEntries(entries) : null;
}

/** Splits a session row into its base columns and attributes. */
export function mapRowToSession<A extends object>(row: Row): DatabaseSession<A> {
	const { id, userId, secretHash, createdAt, lastVerifiedAt, ...attributes } = row;
	return {
		id: id as string,
		userId: userId as string,
		secretHash: normalizeBinary(secretHash) as Uint8Array,
		createdAt: createdAt as Date,
		lastVerifiedAt: lastVerifiedAt as Date,
		attributes: attributes as A,
	};
}

/** Splits a user row into its `id` and attributes. */
export function mapRowToUser<A extends object>(row: Row): DatabaseUser<A> {
	const { id, ...attributes } = row;
	return {
		id: id as string,
		attributes: attributes as A,
	};
}

/**
 * Splits a joined session/user row, as returned by drizzle for an inner join,
 * into a session and its user.
 *
 * Fails closed: a misconfigured (non-binary) secretHash column can never
 * match a real secret, so the session is treated as missing. This keeps
 * "existing session with bad hash" indistinguishable from "session not
 * found", which an error path would otherwise expose.
 */
export function mapJoinedRow<S extends object, U extends object>(
	row: unknown,
	sessionTable: Table,
	userTable: Table
): { session: DatabaseSession<S>; user: DatabaseUser<U> } | null {
	if (!row) return null;
	const joined = row as Record<string, Row | undefined>;
	const sessionRow = joined[getTableName(sessionTable)];
	const userRow = joined[getTableName(userTable)];
	if (!sessionRow || !userRow) return null;
	const secretHash = normalizeBinary(sessionRow.secretHash);
	if (!isSecretHash(secretHash)) return null;

	return { session: mapRowToSession<S>({ ...sessionRow, secretHash }), user: mapRowToUser<U>(userRow) };
}
