import type { Adapter, Attributes, DatabaseSession, DatabaseUser } from "@nyx-auth/core";
import type { Table } from "drizzle-orm";
import { eq, getTableName, lte } from "drizzle-orm";
import type { SQLiteAsyncDatabase, SQLiteColumn, SQLiteTableWithColumns } from "drizzle-orm/sqlite-core";
import { toAdapterError } from "./errors";
import type { SessionRow, UserRow } from "./rows";
import { isSessionRow, mapRowToSession, mapRowToUser } from "./rows";
import { stripSessionReservedAttributes, stripUserReservedAttributes } from "./sanitize";

type AttributeColumn<T> = SQLiteColumn<{
	dataType: any;
	notNull: boolean;
	hasDefault: boolean;
	data: T;
	driverParam: any;
	name: any;
	tableName: any;
	enumValues: any;
	isPrimaryKey: boolean;
	isAutoincrement: boolean;
	hasRuntimeDefault: boolean;
	generated: any;
	identity: any;
}>;

type BaseColumns = {
	id: SQLiteColumn<{
		dataType: any;
		notNull: true;
		hasDefault: boolean;
		data: string;
		driverParam: any;
		name: any;
		tableName: any;
		enumValues: any;
		isPrimaryKey: any;
		isAutoincrement: any;
		hasRuntimeDefault: any;
		generated: any;
		identity: any;
	}>;
	userId: SQLiteColumn<{
		dataType: any;
		notNull: true;
		hasDefault: boolean;
		data: string;
		driverParam: any;
		name: any;
		tableName: any;
		enumValues: any;
		isPrimaryKey: any;
		isAutoincrement: any;
		hasRuntimeDefault: any;
		generated: any;
		identity: any;
	}>;
	secretHash: SQLiteColumn<{
		dataType: any;
		notNull: true;
		hasDefault: boolean;
		data: Uint8Array;
		driverParam: any;
		name: any;
		tableName: any;
		enumValues: any;
		isPrimaryKey: any;
		isAutoincrement: any;
		hasRuntimeDefault: any;
		generated: any;
		identity: any;
	}>;
	createdAt: SQLiteColumn<{
		dataType: any;
		notNull: true;
		hasDefault: boolean;
		data: Date;
		driverParam: any;
		name: any;
		tableName: any;
		enumValues: any;
		isPrimaryKey: any;
		isAutoincrement: any;
		hasRuntimeDefault: any;
		generated: any;
		identity: any;
	}>;
	lastVerifiedAt: SQLiteColumn<{
		dataType: any;
		notNull: true;
		hasDefault: boolean;
		data: Date;
		driverParam: any;
		name: any;
		tableName: any;
		enumValues: any;
		isPrimaryKey: any;
		isAutoincrement: any;
		hasRuntimeDefault: any;
		generated: any;
		identity: any;
	}>;
};

type UserBaseColumns = {
	id: SQLiteColumn<{
		dataType: any;
		notNull: true;
		hasDefault: boolean;
		data: string;
		driverParam: any;
		name: any;
		tableName: any;
		enumValues: any;
		isPrimaryKey: any;
		isAutoincrement: any;
		hasRuntimeDefault: any;
		generated: any;
		identity: any;
	}>;
};

/**
 * A SQLite session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 *
 * @typeParam A - The session attribute columns, inferred from your table.
 */
export type SQLiteSessionTable<A extends Record<string, any> = object> = SQLiteTableWithColumns<{
	dialect: "sqlite";
	columns: BaseColumns & { [K in keyof A as K extends keyof BaseColumns ? never : K]: AttributeColumn<A[K]> };
	schema: any;
	name: any;
}>;

/**
 * A SQLite user table definition.
 *
 * Requires a base `id` column; any additional columns are treated as user
 * attributes.
 *
 * @typeParam A - The user attribute columns, inferred from your table.
 */
export type SQLiteUserTable<A extends Record<string, any> = object> = SQLiteTableWithColumns<{
	dialect: "sqlite";
	columns: UserBaseColumns & { [K in keyof A as K extends keyof UserBaseColumns ? never : K]: AttributeColumn<A[K]> };
	schema: any;
	name: any;
}>;

export function createSQLiteAdapter<A extends Attributes, UA extends Attributes>(
	db: SQLiteAsyncDatabase<any, any, any>,
	sessionTable: SQLiteSessionTable,
	userTable: SQLiteUserTable
): Adapter<A, UA> {
	return new SQLiteCoreAdapter<A, UA>(db, sessionTable, userTable);
}

class SQLiteCoreAdapter<A extends Attributes, UA extends Attributes> implements Adapter<A, UA> {
	private db: SQLiteAsyncDatabase<any, any, any>;
	private sessionTable: SQLiteSessionTable;
	private userTable: SQLiteUserTable;

	constructor(db: SQLiteAsyncDatabase<any, any, any>, sessionTable: SQLiteSessionTable, userTable: SQLiteUserTable) {
		this.db = db;
		this.sessionTable = sessionTable;
		this.userTable = userTable;
	}

	async insertSession(session: DatabaseSession<A["insert"]>): Promise<DatabaseSession<A["select"]>> {
		return Promise.resolve()
			.then(() =>
				this.db
					.insert(this.sessionTable)
					.values({
						id: session.id,
						userId: session.userId,
						secretHash: session.secretHash,
						createdAt: session.createdAt,
						lastVerifiedAt: session.lastVerifiedAt,
						...stripSessionReservedAttributes(session.attributes),
					})
					.returning()
					.all()
			)
			.then(([row]) => {
				if (!row) throw new Error("Failed to retrieve inserted session");
				return mapRowToSession<A["select"]>(row);
			})
			.catch((cause) => {
				throw toAdapterError("sqlite", "insertSession", cause);
			});
	}

	async updateSessionbyId(sessionId: string, session: Partial<Omit<DatabaseSession<Partial<A["select"]>>, "id" | "userId">>): Promise<void> {
		const values: Record<string, unknown> = {
			...stripSessionReservedAttributes(session.attributes),
		};
		if (session.secretHash !== undefined) values.secretHash = session.secretHash;
		if (session.createdAt !== undefined) values.createdAt = session.createdAt;
		if (session.lastVerifiedAt !== undefined) values.lastVerifiedAt = session.lastVerifiedAt;

		if (Object.keys(values).length === 0) return;

		return Promise.resolve()
			.then(() => this.db.update(this.sessionTable).set(values).where(eq(this.sessionTable.id, sessionId)).run())
			.then(() => {})
			.catch((cause) => {
				throw toAdapterError("sqlite", "updateSessionbyId", cause);
			});
	}

	async deleteSessionById(sessionId: string): Promise<boolean> {
		return Promise.resolve()
			.then(() => this.db.delete(this.sessionTable).where(eq(this.sessionTable.id, sessionId)).returning({ id: this.sessionTable.id }).all())
			.then((deleted) => deleted.length > 0)
			.catch((cause) => {
				throw toAdapterError("sqlite", "deleteSessionById", cause);
			});
	}

	async deleteSessionsByUserId(userId: string): Promise<boolean> {
		return Promise.resolve()
			.then(() => this.db.delete(this.sessionTable).where(eq(this.sessionTable.userId, userId)).returning({ id: this.sessionTable.id }).all())
			.then((deleted) => deleted.length > 0)
			.catch((cause) => {
				throw toAdapterError("sqlite", "deleteSessionsByUserId", cause);
			});
	}

	async deleteExpiredSessions(olderThan: Date): Promise<number> {
		return Promise.resolve()
			.then(() =>
				this.db.delete(this.sessionTable).where(lte(this.sessionTable.lastVerifiedAt, olderThan)).returning({ id: this.sessionTable.id }).all()
			)
			.then((deleted) => deleted.length)
			.catch((cause) => {
				throw toAdapterError("sqlite", "deleteExpiredSessions", cause);
			});
	}

	async insertUser(user: DatabaseUser<UA["insert"]>): Promise<DatabaseUser<UA["select"]>> {
		return Promise.resolve()
			.then(() =>
				this.db
					.insert(this.userTable)
					.values({
						id: user.id,
						...stripUserReservedAttributes(user.attributes),
					})
					.returning()
					.all()
			)
			.then(([row]) => {
				if (!row) throw new Error("Failed to retrieve inserted user");
				return mapRowToUser<UA["select"]>(row);
			})
			.catch((cause) => {
				throw toAdapterError("sqlite", "insertUser", cause);
			});
	}

	async findUserById(userId: string): Promise<DatabaseUser<UA["select"]> | null> {
		return Promise.resolve()
			.then(() => this.db.select().from(this.userTable).where(eq(this.userTable.id, userId)).get())
			.then((row) => {
				if (!row) return null;
				return mapRowToUser<UA["select"]>(row);
			})
			.catch((cause) => {
				throw toAdapterError("sqlite", "findUserById", cause);
			});
	}

	async updateUserbyId(userId: string, user: Partial<Omit<DatabaseUser<Partial<UA["select"]>>, "id">>): Promise<void> {
		const values = stripUserReservedAttributes(user.attributes);
		if (Object.keys(values).length === 0) return;

		return Promise.resolve()
			.then(() => this.db.update(this.userTable).set(values).where(eq(this.userTable.id, userId)).run())
			.then(() => {})
			.catch((cause) => {
				throw toAdapterError("sqlite", "updateUserbyId", cause);
			});
	}

	async deleteUserById(userId: string): Promise<void> {
		return Promise.resolve()
			.then(() => this.db.delete(this.userTable).where(eq(this.userTable.id, userId)).run())
			.then(() => {})
			.catch((cause) => {
				throw toAdapterError("sqlite", "deleteUserById", cause);
			});
	}

	async findSessionWithUserById(sessionId: string): Promise<{ session: DatabaseSession<A["select"]>; user: DatabaseUser<UA["select"]> } | null> {
		return Promise.resolve()
			.then(() =>
				this.db
					.select()
					.from(this.sessionTable)
					.innerJoin(this.userTable, eq(this.sessionTable.userId, this.userTable.id))
					.where(eq(this.sessionTable.id, sessionId))
					.get()
			)
			.then((row) => {
				const result = row as Record<string, SessionRow | UserRow> | undefined;
				if (!result) return null;

				const sessionTableName = getTableName<Table>(this.sessionTable);
				const userTableName = getTableName<Table>(this.userTable);

				const sessionRow = result[sessionTableName];
				const userRow = result[userTableName];
				if (!sessionRow || !userRow) return null;

				// Fail closed: a misconfigured (non-binary) secretHash column can
				// never match a real secret, so treat the session as invalid. This
				// keeps "existing session with bad hash" indistinguishable from
				// "session not found", which an error path would otherwise expose.
				if (!isSessionRow(sessionRow)) {
					return null;
				}

				const dbSession = mapRowToSession<A["select"]>(sessionRow);
				const dbUser = mapRowToUser<UA["select"]>(userRow);

				return { session: dbSession, user: dbUser };
			})
			.catch((cause) => {
				throw toAdapterError("sqlite", "findSessionWithUserById", cause);
			});
	}
}
