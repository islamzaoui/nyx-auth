import type { Adapter, Attributes, DatabaseSession, DatabaseUser, SessionUpdate, UserUpdate } from "@nyx-auth/core";
import { and, type Column, eq, lte } from "drizzle-orm";
import { getTableConfig, type PgAsyncDatabase, type PgColumn, type PgTableWithColumns } from "drizzle-orm/pg-core";
import {
	guardUniqueViolation,
	insertNotReturned,
	mapJoinedRow,
	mapRowToSession,
	mapRowToUser,
	resolveUniqueColumn,
	sessionInsertValues,
	sessionUpdateValues,
	uniqueUserColumns,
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
	userTable: PgUserTable
): Adapter<S, U> {
	return new PostgresCoreAdapter<S, U>(db, sessionTable, userTable);
}

class PostgresCoreAdapter<S extends Attributes, U extends Attributes> implements Adapter<S, U> {
	private readonly db: PgAsyncDatabase<any, any>;
	private readonly sessionTable: PgSessionTable;
	private readonly userTable: PgUserTable;
	// Columns of the users table that can be looked up by a unique value, keyed by attribute name.
	private readonly uniqueUserColumns: Map<string, Column>;

	constructor(db: PgAsyncDatabase<any, any>, sessionTable: PgSessionTable, userTable: PgUserTable) {
		this.db = db;
		this.sessionTable = sessionTable;
		this.userTable = userTable;
		this.uniqueUserColumns = uniqueUserColumns(userTable, getTableConfig(userTable));
	}

	async insertSession(session: DatabaseSession<S["insert"]>): Promise<DatabaseSession<S["select"]>> {
		const [row] = await this.db.insert(this.sessionTable).values(sessionInsertValues(session)).returning();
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

	async deleteSessionsByUserId(userId: string): Promise<boolean> {
		const deleted = await this.db.delete(this.sessionTable).where(eq(this.sessionTable.userId, userId)).returning({ id: this.sessionTable.id });
		return deleted.length > 0;
	}

	async deleteExpiredSessions(olderThan: Date): Promise<number> {
		const deleted = await this.db
			.delete(this.sessionTable)
			.where(lte(this.sessionTable.lastVerifiedAt, olderThan))
			.returning({ id: this.sessionTable.id });
		return deleted.length;
	}

	async findSessionsByUserId(userId: string): Promise<DatabaseSession<S["select"]>[]> {
		const rows = await this.db.select().from(this.sessionTable).where(eq(this.sessionTable.userId, userId));
		return rows.map((row) => mapRowToSession<S["select"]>(row));
	}

	async insertUser(user: DatabaseUser<U["insert"]>): Promise<DatabaseUser<U["select"]>> {
		const [row] = await guardUniqueViolation(() => this.db.insert(this.userTable).values(userInsertValues(user)).returning());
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

	async updateUserById(userId: string, user: UserUpdate<U>): Promise<void> {
		const values = userUpdateValues(user);
		if (!values) return;

		await guardUniqueViolation(() => this.db.update(this.userTable).set(values).where(eq(this.userTable.id, userId)));
	}

	async deleteUserById(userId: string): Promise<void> {
		await this.db.delete(this.userTable).where(eq(this.userTable.id, userId));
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
