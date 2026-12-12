import type { Adapter, Attributes, DatabaseSession, DatabaseUser, DeleteExpiredSessionsOptions, SessionUpdate, UserUpdate } from "@nyx-auth/core";
import { and, type Column, eq, ne } from "drizzle-orm";
import { getTableConfig, type MySqlAsyncDatabase, type MySqlColumn, type MySqlTableWithColumns } from "drizzle-orm/mysql-core";
import {
	expiredSessionsCondition,
	explicitPrimaryKeyNames,
	guardForeignKeyViolation,
	guardUniqueViolation,
	insertNotReturned,
	mapJoinedRow,
	mapRowToSession,
	mapRowToUser,
	resolveUniqueColumn,
	sessionInsertValues,
	sessionUpdateValues,
	uniqueUserColumns,
	userForeignKeyNames,
	userInsertValues,
	userUpdateValues,
} from "./shared";

/** A non-null column holding `Data`, as required of the base columns. */
type NotNullColumn<Data> = MySqlColumn<
	{
		dataType: any;
		notNull: true;
		hasDefault: boolean;
		data: Data;
		driverParam: any;
		name: any;
		tableName: any;
		enumValues: any;
		isPrimaryKey: any;
		isAutoincrement: any;
		hasRuntimeDefault: any;
		generated: any;
		identity: any;
	},
	any
>;

type SessionColumns = {
	id: NotNullColumn<string>;
	userId: NotNullColumn<string>;
	secretHash: NotNullColumn<Uint8Array>;
	createdAt: NotNullColumn<Date>;
	lastVerifiedAt: NotNullColumn<Date>;
};

type UserColumns = {
	id: NotNullColumn<string>;
};

/**
 * A MySQL session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 */
export type MySQLSessionTable = MySqlTableWithColumns<{
	dialect: "mysql";
	columns: SessionColumns;
	schema: any;
	name: any;
}>;

/**
 * A MySQL user table definition.
 *
 * Requires a base `id` column; any additional columns are treated as user
 * attributes.
 */
export type MySQLUserTable = MySqlTableWithColumns<{
	dialect: "mysql";
	columns: UserColumns;
	schema: any;
	name: any;
}>;

export function createMySQLAdapter<S extends Attributes, U extends Attributes>(
	db: MySqlAsyncDatabase<any, any>,
	sessionTable: MySQLSessionTable,
	userTable: MySQLUserTable,
	uniqueKeys: readonly string[] | undefined
): Adapter<S, U> {
	return new MySQLCoreAdapter<S, U>(db, sessionTable, userTable, uniqueKeys);
}

class MySQLCoreAdapter<S extends Attributes, U extends Attributes> implements Adapter<S, U> {
	private readonly db: MySqlAsyncDatabase<any, any>;
	private readonly sessionTable: MySQLSessionTable;
	private readonly userTable: MySQLUserTable;
	// Columns of the users table that can be looked up by a unique value, keyed by attribute name.
	private readonly uniqueUserColumns: Map<string, Column>;
	private readonly primaryKeyNames: string[];
	private readonly sessionUserForeignKeys: string[];

	constructor(
		db: MySqlAsyncDatabase<any, any>,
		sessionTable: MySQLSessionTable,
		userTable: MySQLUserTable,
		uniqueKeys: readonly string[] | undefined
	) {
		this.db = db;
		this.sessionTable = sessionTable;
		this.userTable = userTable;
		this.uniqueUserColumns = uniqueUserColumns(userTable, getTableConfig(userTable), uniqueKeys);
		this.primaryKeyNames = explicitPrimaryKeyNames(getTableConfig(userTable).primaryKeys);
		this.sessionUserForeignKeys = userForeignKeyNames(sessionTable, getTableConfig(sessionTable).foreignKeys);
	}

	/** Runs a session insert, converting a missing-user violation, see {@link guardForeignKeyViolation}. */
	private guardSessionForeignKey<T>(operation: () => PromiseLike<T> | T): Promise<T> {
		return guardForeignKeyViolation(this.sessionTable, operation, this.sessionUserForeignKeys);
	}

	async insertSession(session: DatabaseSession<S["insert"]>): Promise<DatabaseSession<S["select"]>> {
		// MySQL has no RETURNING, so the inserted row is read back. The
		// read-back is done inside the same transaction so a concurrent
		// delete or replica lag cannot make it miss the inserted row.
		// The miss is thrown inside the transaction so it rolls back the insert.
		const row = await this.guardSessionForeignKey(() =>
			this.db.transaction(async (tx) => {
				await tx.insert(this.sessionTable).values(sessionInsertValues(session));
				const [inserted] = await tx.select().from(this.sessionTable).where(eq(this.sessionTable.id, session.id)).limit(1);
				if (!inserted) throw insertNotReturned("session");
				return inserted;
			})
		);
		return mapRowToSession<S["select"]>(row);
	}

	async updateSessionById(userId: string, sessionId: string, session: SessionUpdate<S>): Promise<boolean> {
		const values = sessionUpdateValues(session);
		if (!values) return false;

		// mysql2 connects with CLIENT_FOUND_ROWS, so `affectedRows` counts
		// matched rows. Drivers that only report changed rows return `false`
		// when every written value was already stored.
		const result = await this.db
			.update(this.sessionTable)
			.set(values)
			.where(and(eq(this.sessionTable.id, sessionId), eq(this.sessionTable.userId, userId)));
		return affectedRows(result) > 0;
	}

	async deleteSessionById(userId: string, sessionId: string): Promise<boolean> {
		const result = await this.db.delete(this.sessionTable).where(and(eq(this.sessionTable.id, sessionId), eq(this.sessionTable.userId, userId)));
		return affectedRows(result) > 0;
	}

	async deleteSessionsByUserId(userId: string, options?: { exceptSessionId?: string }): Promise<boolean> {
		const result = await this.db
			.delete(this.sessionTable)
			.where(
				and(
					eq(this.sessionTable.userId, userId),
					options?.exceptSessionId === undefined ? undefined : ne(this.sessionTable.id, options.exceptSessionId)
				)
			);
		return affectedRows(result) > 0;
	}

	async deleteExpiredSessions(options: DeleteExpiredSessionsOptions): Promise<number> {
		const query = this.db.delete(this.sessionTable).where(expiredSessionsCondition(this.sessionTable, options));
		const result = await (options.limit === undefined ? query : query.limit(options.limit));
		return affectedRows(result);
	}

	async findSessionById(sessionId: string): Promise<DatabaseSession<S["select"]> | null> {
		const [row] = await this.db.select().from(this.sessionTable).where(eq(this.sessionTable.id, sessionId)).limit(1);
		return row ? mapRowToSession<S["select"]>(row) : null;
	}

	async findSessionsByUserId(userId: string): Promise<DatabaseSession<S["select"]>[]> {
		const rows = await this.db.select().from(this.sessionTable).where(eq(this.sessionTable.userId, userId));
		return rows.map((row) => mapRowToSession<S["select"]>(row));
	}

	/** Runs a user write, converting unique violations, see {@link guardUniqueViolation}. */
	private guardUnique<T>(operation: () => PromiseLike<T> | T): Promise<T> {
		return guardUniqueViolation(this.userTable, operation, this.primaryKeyNames);
	}

	async insertUser(user: DatabaseUser<U["insert"]>): Promise<DatabaseUser<U["select"]>> {
		// The miss is thrown inside the transaction so it rolls back the insert.
		const row = await this.guardUnique(() =>
			this.db.transaction(async (tx) => {
				await tx.insert(this.userTable).values(userInsertValues(user));
				const [inserted] = await tx.select().from(this.userTable).where(eq(this.userTable.id, user.id)).limit(1);
				if (!inserted) throw insertNotReturned("user");
				return inserted;
			})
		);
		return mapRowToUser<U["select"]>(row);
	}

	async findUserById(userId: string): Promise<DatabaseUser<U["select"]> | null> {
		const [row] = await this.db.select().from(this.userTable).where(eq(this.userTable.id, userId)).limit(1);
		return row ? mapRowToUser<U["select"]>(row) : null;
	}

	async findUserByUniqueAttribute(key: string, value: unknown): Promise<DatabaseUser<U["select"]> | null> {
		const column = resolveUniqueColumn(this.uniqueUserColumns, key);
		const [row] = await this.db.select().from(this.userTable).where(eq(column, value)).limit(1);
		return row ? mapRowToUser<U["select"]>(row) : null;
	}

	async updateUserById(userId: string, user: UserUpdate<U>): Promise<boolean> {
		const values = userUpdateValues(user);
		if (!values) return false;

		const result = await this.guardUnique(() => this.db.update(this.userTable).set(values).where(eq(this.userTable.id, userId)));
		return affectedRows(result) > 0;
	}

	async deleteUserById(userId: string): Promise<boolean> {
		const result = await this.db.delete(this.userTable).where(eq(this.userTable.id, userId));
		return affectedRows(result) > 0;
	}

	async findSessionWithUserById(sessionId: string): Promise<{ session: DatabaseSession<S["select"]>; user: DatabaseUser<U["select"]> } | null> {
		const [row] = await this.db
			.select()
			.from(this.sessionTable)
			.innerJoin(this.userTable, eq(this.sessionTable.userId, this.userTable.id))
			.where(eq(this.sessionTable.id, sessionId))
			.limit(1);
		return mapJoinedRow<S["select"], U["select"]>(row, this.sessionTable, this.userTable);
	}
}

// MySQL drivers report affected rows differently: the mysql2 driver returns a
// `[ResultSetHeader, FieldPacket[]]` tuple (affectedRows on the header), while
// other drivers (e.g. PlanetScale) return a plain object with `affectedRows`
// or `rowsAffected`. Normalize both shapes so delete results are correct
// regardless of the driver.
export function affectedRows(result: unknown): number {
	if (Array.isArray(result)) {
		return (result[0] as { affectedRows?: number })?.affectedRows ?? 0;
	}
	const objectResult = result as { affectedRows?: number; rowsAffected?: number } | undefined;
	return objectResult?.affectedRows ?? objectResult?.rowsAffected ?? 0;
}
