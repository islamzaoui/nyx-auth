import {
	AdapterError,
	type ConstraintDetails,
	type DatabaseSession,
	type DatabaseUser,
	type DeleteExpiredSessionsOptions,
	type SessionUpdate,
	type UserUpdate,
} from "@nyx-auth/core";
import { type Column, getColumns, getTableName, lte, type SQL, type Table } from "drizzle-orm";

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
 * Validates the tables given to an adapter factory: they must have distinct
 * names and the session table's base columns must be able to hold what
 * nyx-auth writes.
 *
 * @throws {AdapterError} with code `INVALID_OPTIONS`.
 */
export function assertTables(sessionTable: Table, userTable: Table): void {
	if (getTableName(sessionTable) === getTableName(userTable)) {
		throw new AdapterError(
			"INVALID_OPTIONS",
			`DrizzleAdapter: sessions and users tables must have distinct names, both are named "${getTableName(sessionTable)}"`
		);
	}
	assertSessionTableColumns(sessionTable);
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
	/** Table-level primary keys (`primaryKey({ columns })`), which do not set the column's `primary` flag. */
	primaryKeys: { columns: { name: string }[] }[];
}

/**
 * The constraint names the database reports for the table's primary key when
 * they were set explicitly (`primaryKey({ name })`). Without one, the default
 * name is used instead, see {@link describeUniqueViolation}.
 */
export function explicitPrimaryKeyNames(primaryKeys: readonly object[]): string[] {
	// MySQL and SQLite primary keys carry no name, so only PostgreSQL names are read.
	return primaryKeys.flatMap((primaryKey) => {
		const { name } = primaryKey as { name?: unknown };
		return typeof name === "string" && name.length > 0 ? [postgresIdentifier(name)] : [];
	});
}

/** PostgreSQL's identifier limit: `NAMEDATALEN - 1` bytes. Longer names are truncated by the server. */
const POSTGRES_IDENTIFIER_MAX_BYTES = 63;

/**
 * Returns the name PostgreSQL stores and reports for `name`. Identifiers longer
 * than 63 bytes are cut at a character boundary, so a generated name such as a
 * long foreign key name no longer matches the name in the error.
 */
export function postgresIdentifier(name: string): string {
	const encoder = new TextEncoder();
	if (encoder.encode(name).length <= POSTGRES_IDENTIFIER_MAX_BYTES) return name;
	let result = "";
	let bytes = 0;
	for (const character of name) {
		const size = encoder.encode(character).length;
		if (bytes + size > POSTGRES_IDENTIFIER_MAX_BYTES) break;
		result += character;
		bytes += size;
	}
	return result;
}

/** The primary key of a users table, as {@link describeUniqueViolation} uses it. */
export interface PrimaryKeyInfo {
	/** The constraint names set explicitly with `primaryKey({ name })`, see {@link explicitPrimaryKeyNames}. */
	names: readonly string[];
	/** The database names of the primary key columns, including those of a table-level `primaryKey({ columns })`. */
	columns: readonly string[];
}

/** Reads the primary key of a table from `getTableConfig(table).primaryKeys`. */
export function primaryKeyInfo(primaryKeys: readonly { columns: { name: string }[] }[]): PrimaryKeyInfo {
	return {
		names: explicitPrimaryKeyNames(primaryKeys),
		columns: primaryKeys.flatMap((primaryKey) => primaryKey.columns.map((column) => column.name)),
	};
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

	// A `.unique()` column that is also in a table-level primary key is still the primary key.
	const primaryColumnNames = new Set(input.primaryKeys.flatMap((primaryKey) => primaryKey.columns.map((column) => column.name)));

	const keys = new Set<string>();
	for (const [key, column] of Object.entries(input.columns)) {
		if (column.primary || primaryColumnNames.has(column.name)) continue;
		if (column.isUnique || uniqueColumnNames.has(column.name)) {
			keys.add(key);
		}
	}
	return keys;
}

function hasName(value: unknown): value is { name: string } {
	return typeof value === "object" && value !== null && "name" in value && typeof value.name === "string";
}

/**
 * Resolves the columns of a user table that can be looked up by a unique
 * value, once, keyed by attribute name, so lookups do not re-read the table
 * definition.
 *
 * By default these are the unique columns found in the table definition.
 * `uniqueKeys` optionally narrows them to the ones the application declared
 * (which is also what the types then allow in `nyx.user.getBy`). Every
 * declared key must really be unique in the schema, otherwise a lookup could
 * match several rows, so this throws instead of letting the declaration drift
 * from the database. Only declared keys are returned, so the runtime accepts
 * exactly what the types accept.
 *
 * @throws {AdapterError} with code `INVALID_OPTIONS` for a declared key that is not a unique, non-primary column.
 */
export function uniqueUserColumns(
	userTable: Table,
	config: Omit<UniqueColumnsInput, "columns">,
	uniqueKeys?: readonly string[] | undefined
): Map<string, Column> {
	const columns = getColumns(userTable) as Record<string, Column>;
	const schemaKeys = findUniqueAttributeKeys({ ...config, columns });
	if (!uniqueKeys) {
		return new Map([...schemaKeys].map((key) => [key, columns[key] as Column]));
	}

	const invalid = uniqueKeys.filter((key) => !schemaKeys.has(key));
	if (invalid.length > 0) {
		const available = [...schemaKeys].map((key) => `"${key}"`).join(", ") || "none";
		throw new AdapterError(
			"INVALID_OPTIONS",
			`DrizzleAdapter: uniqueKeys ${invalid.map((key) => `"${key}"`).join(", ")} of table "${getTableName(userTable)}" must be unique, non-primary columns (unique in the schema: ${available})`
		);
	}
	return new Map(uniqueKeys.map((key) => [key, columns[key] as Column]));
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
const SQLITE_PRIMARYKEY_CODES = new Set(["SQLITE_CONSTRAINT_PRIMARYKEY", 1555]);
// MySQL ER_DUP_ENTRY, also reported by MySQL-compatible serverless drivers.
const MYSQL_DUP_ENTRY_ERRNO = 1062;
// Last resort for drivers that only expose a message (e.g. Cloudflare D1).
const UNIQUE_VIOLATION_MESSAGE = /UNIQUE constraint failed|Duplicate entry|duplicate key value violates unique constraint/i;

const FOREIGN_KEY_VIOLATION_CODES = new Set(["SQLITE_CONSTRAINT_FOREIGNKEY", "23503", "ER_NO_REFERENCED_ROW", "ER_NO_REFERENCED_ROW_2"]);
// SQLite SQLITE_CONSTRAINT_FOREIGNKEY, MySQL ER_NO_REFERENCED_ROW_2 and ER_NO_REFERENCED_ROW.
const FOREIGN_KEY_VIOLATION_ERRNOS = new Set([787, 1452, 1216]);
const FOREIGN_KEY_VIOLATION_MESSAGE = /FOREIGN KEY constraint failed|violates foreign key constraint|foreign key constraint fails/i;

interface DriverErrorFields {
	code?: unknown;
	extendedCode?: unknown;
	errno?: unknown;
}

/** Yields `error` and every error in its `cause` chain (drizzle wraps driver errors). */
function* errorChain(error: unknown): Generator<Error> {
	for (let current = error; current instanceof Error; current = current.cause as unknown) {
		yield current;
	}
}

// Only the innermost error of a chain (the driver's own error) may be matched by
// message. Wrappers such as drizzle's DrizzleQueryError carry the query parameters
// in their message, so a parameter containing "UNIQUE constraint failed" must not
// classify the failure.
function isInnermost(error: Error): boolean {
	return !(error.cause instanceof Error);
}

function matchesUniqueViolation(error: Error): boolean {
	const { code, extendedCode, errno } = error as DriverErrorFields;
	if (typeof code === "string" && UNIQUE_VIOLATION_CODES.has(code)) return true;
	if (typeof extendedCode === "string" && UNIQUE_VIOLATION_CODES.has(extendedCode)) return true;
	if (typeof extendedCode === "number" && SQLITE_UNIQUE_EXTENDED_CODES.has(extendedCode)) return true;
	if (typeof errno === "number" && (errno === MYSQL_DUP_ENTRY_ERRNO || SQLITE_UNIQUE_EXTENDED_CODES.has(errno))) return true;
	return isInnermost(error) && UNIQUE_VIOLATION_MESSAGE.test(error.message);
}

function matchesForeignKeyViolation(error: Error): boolean {
	const { code, extendedCode, errno } = error as DriverErrorFields;
	if (typeof code === "string" && FOREIGN_KEY_VIOLATION_CODES.has(code)) return true;
	if (typeof extendedCode === "string" && FOREIGN_KEY_VIOLATION_CODES.has(extendedCode)) return true;
	if (typeof extendedCode === "number" && FOREIGN_KEY_VIOLATION_ERRNOS.has(extendedCode)) return true;
	if (typeof errno === "number" && FOREIGN_KEY_VIOLATION_ERRNOS.has(errno)) return true;
	return isInnermost(error) && FOREIGN_KEY_VIOLATION_MESSAGE.test(error.message);
}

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
	for (const current of errorChain(error)) {
		if (matchesUniqueViolation(current)) return true;
	}
	return false;
}

/**
 * Returns true when `error`, or any error in its `cause` chain, is a foreign
 * key violation caused by a missing referenced row: SQLite
 * `SQLITE_CONSTRAINT_FOREIGNKEY`, PostgreSQL `23503` and MySQL
 * `ER_NO_REFERENCED_ROW(_2)`. Deleting a row that is still referenced is not
 * matched.
 */
export function isForeignKeyViolation(error: unknown): boolean {
	for (const current of errorChain(error)) {
		if (matchesForeignKeyViolation(current)) return true;
	}
	return false;
}

/** What could be worked out about a unique violation, see {@link describeUniqueViolation}. */
export interface UniqueViolationDetails extends ConstraintDetails {
	/** True when the violated constraint is the primary key, i.e. the id is already in use. */
	primaryKey: boolean;
}

/**
 * Works out which constraint a unique violation hit, from what the database
 * reports:
 *
 * - PostgreSQL: the `constraint` name and the `Key (a, b)=(...)` detail.
 * - SQLite: the `table.column` list in `UNIQUE constraint failed: ...`.
 * - MySQL: the key name in `Duplicate entry '...' for key 'name'`.
 *
 * Column names are translated to attribute names with `columns`. Anything the
 * database does not report is left out.
 *
 * @param error - The error thrown by the database, or an error wrapping it.
 * @param columns - The columns of the users table, keyed by attribute name.
 * @param tableName - The users table name, used to recognize PostgreSQL's default primary key name `<table>_pkey` when no explicit one is given.
 * @param primaryKey - The primary key of the table, see {@link primaryKeyInfo}.
 */
export function describeUniqueViolation(
	error: unknown,
	columns: Record<string, Column>,
	tableName?: string,
	primaryKey: PrimaryKeyInfo = { names: [], columns: [] }
): UniqueViolationDetails {
	const attributeOf = (columnName: string): string => Object.entries(columns).find(([, column]) => column.name === columnName)?.[0] ?? columnName;
	const details: UniqueViolationDetails = { primaryKey: false };
	const primaryConstraintNames =
		primaryKey.names.length > 0 ? primaryKey.names : tableName === undefined ? [] : [postgresIdentifier(`${tableName}_pkey`)];

	for (const current of errorChain(error)) {
		if (!matchesUniqueViolation(current)) continue;
		const { code, extendedCode, constraint, constraint_name, detail } = current as DriverErrorFields & {
			constraint?: unknown;
			constraint_name?: unknown;
			detail?: unknown;
		};

		const constraintName = [constraint, constraint_name].find((value): value is string => typeof value === "string" && value.length > 0);
		if (constraintName) details.constraint = constraintName;
		// The name only decides when the reported columns are unknown (PostgreSQL may omit `detail`, as with
		// row-level security enabled). A unique constraint that happens to share the name is judged by its columns.
		const namedPrimaryKey = constraintName !== undefined && primaryConstraintNames.includes(constraintName);

		// PostgreSQL: `Key (tenant, code)=(t1, c1) already exists.`
		const pgKey = typeof detail === "string" ? /^Key \((.+?)\)=\(/.exec(detail)?.[1] : undefined;
		// SQLite: `UNIQUE constraint failed: users.tenant, users.code`
		const sqliteKey = /UNIQUE constraint failed: (.+)$/.exec(current.message)?.[1];
		const fieldList = pgKey ?? sqliteKey;
		if (fieldList) {
			details.fields = fieldList.split(",").map((name) => attributeOf(name.trim().split(".").pop() ?? name.trim()));
		}

		// MySQL: `Duplicate entry 'a@b.c' for key 'users.email'`
		const mysqlKey = /for key '([^']+)'/.exec(current.message)?.[1];
		if (mysqlKey) {
			details.constraint = mysqlKey;
			if (/(^|\.)PRIMARY$/.test(mysqlKey)) details.primaryKey = true;
		}

		if (SQLITE_PRIMARYKEY_CODES.has(code as string | number) || SQLITE_PRIMARYKEY_CODES.has(extendedCode as string | number)) {
			details.primaryKey = true;
		}
		const primaryColumns = Object.entries(columns).filter(([, column]) => column.primary || primaryKey.columns.includes(column.name));
		const { fields } = details;
		if (fields && fields.length > 0) {
			if (fields.length === primaryColumns.length && fields.every((field) => primaryColumns.some(([key]) => key === field))) {
				details.primaryKey = true;
			}
		} else if (namedPrimaryKey) {
			details.primaryKey = true;
		}
		break;
	}
	return details;
}

/**
 * Runs a user write and awaits it and converts a unique constraint violation into an
 * {@link AdapterError}, keeping the database error as its `cause`:
 *
 * - `ID_COLLISION` when the primary key collided (the id is already in use);
 * - `UNIQUE_VIOLATION` otherwise, with the `fields` / `constraint` the database reports.
 *
 * Any other error propagates unchanged.
 */
export async function guardUniqueViolation<T>(
	userTable: Table,
	operation: () => PromiseLike<T> | T,
	primaryKey: PrimaryKeyInfo = { names: [], columns: [] }
): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (isUniqueViolation(error)) {
			const details = describeUniqueViolation(error, getColumns(userTable) as Record<string, Column>, getTableName(userTable), primaryKey);
			const { fields, constraint } = details;
			if (details.primaryKey) {
				throw new AdapterError("ID_COLLISION", "DrizzleAdapter: the user id is already in use", { cause: error });
			}
			throw new AdapterError("UNIQUE_VIOLATION", "DrizzleAdapter: a unique constraint of the users table was violated", {
				cause: error,
				...(fields && { fields }),
				...(constraint && { constraint }),
			});
		}
		throw error;
	}
}

/** The parts of a drizzle foreign key definition needed to find the user reference. */
export interface ForeignKeyLike {
	getName(): string;
	reference(): { columns: { name: string }[] };
}

/**
 * Returns the names of the session table's foreign keys that reference the
 * `userId` column, as the database reports them in a violation's `constraint`.
 * Empty when the schema declares no such foreign key.
 */
export function userForeignKeyNames(sessionTable: Table, foreignKeys: readonly ForeignKeyLike[]): string[] {
	const userColumn = (getColumns(sessionTable) as Record<string, Column | undefined>).userId?.name;
	if (userColumn === undefined) return [];
	return foreignKeys
		.filter((foreignKey) => foreignKey.reference().columns.some((column) => column.name === userColumn))
		.map((foreignKey) => foreignKey.getName());
}

/**
 * Returns true when the error shows that a reference other than the session's
 * `userId` was violated:
 *
 * - PostgreSQL's detail (`Key (col)=(...) is not present in table ...`) names a
 *   column other than `userId`.
 * - Without a detail, the reported constraint name is not one of the `userId`
 *   foreign keys. Only checked when the schema declares such a foreign key.
 *
 * Drivers that report neither cannot be told apart and return false.
 */
function violatesOtherReference(error: unknown, sessionTable: Table, userForeignKeys: readonly string[]): boolean {
	const userColumn = (getColumns(sessionTable) as Record<string, Column | undefined>).userId?.name;
	for (const current of errorChain(error)) {
		const { detail, constraint, constraint_name } = current as { detail?: unknown; constraint?: unknown; constraint_name?: unknown };
		const fields = typeof detail === "string" ? /^Key \((.+?)\)=/.exec(detail)?.[1] : undefined;
		if (fields !== undefined) {
			const names = fields.split(",").map((name) => name.trim().replace(/^"|"$/g, ""));
			return userColumn === undefined || !names.includes(userColumn);
		}
		const constraintName = [constraint, constraint_name].find((value): value is string => typeof value === "string" && value.length > 0);
		if (constraintName !== undefined && userForeignKeys.length > 0) {
			return !userForeignKeys.includes(constraintName);
		}
	}
	return false;
}

/**
 * Runs a session insert and converts a foreign key violation of the session's
 * `userId` reference (the user does not exist) into an {@link AdapterError} with
 * code `FOREIGN_KEY_VIOLATION`, keeping the database error as its `cause`.
 * Violations of other references propagate unchanged.
 *
 * @param userForeignKeys - The names from {@link userForeignKeyNames}, used when the database reports a constraint name but no detail.
 */
export async function guardForeignKeyViolation<T>(
	sessionTable: Table,
	operation: () => PromiseLike<T> | T,
	userForeignKeys: readonly string[] = []
): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (isForeignKeyViolation(error) && !violatesOtherReference(error, sessionTable, userForeignKeys)) {
			throw new AdapterError("FOREIGN_KEY_VIOLATION", "DrizzleAdapter: the session's user does not exist", { cause: error });
		}
		throw error;
	}
}

/** The `WHERE` condition matching expired sessions: last verified at or before `inactiveBefore`. */
export function expiredSessionsCondition(sessionTable: Table & { lastVerifiedAt: Column }, options: DeleteExpiredSessionsOptions): SQL {
	return lte(sessionTable.lastVerifiedAt, options.inactiveBefore);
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
