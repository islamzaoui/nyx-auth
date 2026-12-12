import type { Adapter, Attributes, DatabaseSession, DatabaseUser, DeleteExpiredSessionsOptions, SessionUpdate, UserUpdate } from "@nyx-auth/core";
import { and, type Column, eq, inArray, ne } from "drizzle-orm";
import { getTableConfig, type PgAsyncDatabase, type PgColumn, type PgTableWithColumns } from "drizzle-orm/pg-core";
import {
	expiredSessionsCondition,
	guardForeignKeyViolation,
	guardUniqueViolation,
	insertNotReturned,
	mapJoinedRow,
	mapRowToSession,
	mapRowToUser,
	type PrimaryKeyInfo,
	postgresIdentifier,
	primaryKeyInfo,
	resolveUniqueColumn,
	sessionInsertValues,
	sessionUpdateValues,
	uniqueUserColumns,
	userForeignKeyNames,
	userInsertValues,
	userUpdateValues,
} from "./shared";

/** A non-null column holding `Data`, as required of the base columns. */
type NotNullColumn<Data> = PgColumn<
	any,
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
 * A PostgreSQL session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 */
export type PgSessionTable = PgTableWithColumns<{
	dialect: "pg";
	columns: SessionColumns;
	schema: any;
	name: any;
}>;

/**
 * A PostgreSQL user table definition.
 *
 * Requires a base `id` column; any additional columns are treated as user
 * attributes.
 */
export type PgUserTable = PgTableWithColumns<{
	dialect: "pg";
	columns: UserColumns;
	schema: any;
	name: any;
}>;

export function createPostgresAdapter<S extends Attributes, U extends Attributes>(
	db: PgAsyncDatabase<any, any>,
	sessionTable: PgSessionTable,
	userTable: PgUserTable,
	uniqueKeys: readonly string[] | undefined
): Adapter<S, U> {
	return new PostgresCoreAdapter<S, U>(db, sessionTable, userTable, uniqueKeys);
}

class PostgresCoreAdapter<S extends Attributes, U extends Attributes> implements Adapter<S, U> {
	private readonly db: PgAsyncDatabase<any, any>;
	private readonly sessionTable: PgSessionTable;
	private readonly userTable: PgUserTable;
	// Columns of the users table that can be looked up by a unique value, keyed by attribute name.
	private readonly uniqueUserColumns: Map<string, Column>;
	private readonly primaryKey: PrimaryKeyInfo;
	private readonly sessionUserForeignKeys: string[];

	constructor(db: PgAsyncDatabase<any, any>, sessionTable: PgSessionTable, userTable: PgUserTable, uniqueKeys: readonly string[] | undefined) {
		this.db = db;
		this.sessionTable = sessionTable;
		this.userTable = userTable;
		this.uniqueUserColumns = uniqueUserColumns(userTable, getTableConfig(userTable), uniqueKeys);
		this.primaryKey = primaryKeyInfo(getTableConfig(userTable).primaryKeys);
		this.sessionUserForeignKeys = userForeignKeyNames(sessionTable, getTableConfig(sessionTable).foreignKeys).map(postgresIdentifier);
	}

	/** Runs a session insert, converting a missing-user violation, see {@link guardForeignKeyViolation}. */
	private guardSessionForeignKey<T>(operation: () => PromiseLike<T> | T): Promise<T> {
		return guardForeignKeyViolation(this.sessionTable, operation, this.sessionUserForeignKeys);
	}

	async insertSession(session: DatabaseSession<S["insert"]>): Promise<DatabaseSession<S["select"]>> {
		const [row] = await this.guardSessionForeignKey(() => this.db.insert(this.sessionTable).values(sessionInsertValues(session)).returning());
		if (!row) throw insertNotReturned("session");
		return mapRowToSession<S["select"]>(row);
	}

	async updateSessionById(userId: string, sessionId: string, session: SessionUpdate<S>): Promise<boolean> {
		const values = sessionUpdateValues(session);
		if (!values) return false;

		const updated = await this.db
			.update(this.sessionTable)
			.set(values)
			.where(and(eq(this.sessionTable.id, sessionId), eq(this.sessionTable.userId, userId)))
			.returning({ id: this.sessionTable.id });
		return updated.length > 0;
	}

	async deleteSessionById(userId: string, sessionId: string): Promise<boolean> {
		const deleted = await this.db
			.delete(this.sessionTable)
			.where(and(eq(this.sessionTable.id, sessionId), eq(this.sessionTable.userId, userId)))
			.returning({ id: this.sessionTable.id });
		return deleted.length > 0;
	}

	async deleteSessionsByUserId(userId: string, options?: { exceptSessionId?: string }): Promise<boolean> {
		const deleted = await this.db
			.delete(this.sessionTable)
			.where(
				and(
					eq(this.sessionTable.userId, userId),
					options?.exceptSessionId === undefined ? undefined : ne(this.sessionTable.id, options.exceptSessionId)
				)
			)
			.returning({ id: this.sessionTable.id });
		return deleted.length > 0;
	}

	async deleteExpiredSessions(options: DeleteExpiredSessionsOptions): Promise<number> {
		const expired = expiredSessionsCondition(this.sessionTable, options);
		// The expiry predicate stays on the outer delete too: a row refreshed
		// after the subquery snapshot is re-checked against its new version.
		const condition =
			options.limit === undefined
				? expired
				: and(
						expired,
						inArray(this.sessionTable.id, this.db.select({ id: this.sessionTable.id }).from(this.sessionTable).where(expired).limit(options.limit))
					);
		const deleted = await this.db.delete(this.sessionTable).where(condition).returning({ id: this.sessionTable.id });
		return deleted.length;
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
		return guardUniqueViolation(this.userTable, operation, this.primaryKey);
	}

	async insertUser(user: DatabaseUser<U["insert"]>): Promise<DatabaseUser<U["select"]>> {
		const [row] = await this.guardUnique(() => this.db.insert(this.userTable).values(userInsertValues(user)).returning());
		if (!row) throw insertNotReturned("user");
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

		const updated = await this.guardUnique(() =>
			this.db.update(this.userTable).set(values).where(eq(this.userTable.id, userId)).returning({ id: this.userTable.id })
		);
		return updated.length > 0;
	}

	async deleteUserById(userId: string): Promise<boolean> {
		const deleted = await this.db.delete(this.userTable).where(eq(this.userTable.id, userId)).returning({ id: this.userTable.id });
		return deleted.length > 0;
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
