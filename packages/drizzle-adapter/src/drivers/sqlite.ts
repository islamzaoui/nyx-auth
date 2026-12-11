import type { Adapter, Attributes, DatabaseSession, DatabaseUser, SessionUpdate, UserUpdate } from "@nyx-auth/core";
import { and, eq, getTableColumns, getTableName, lte } from "drizzle-orm";
import { getTableConfig, type SQLiteAsyncDatabase, type SQLiteColumn, type SQLiteTableWithColumns } from "drizzle-orm/sqlite-core";
import { findUniqueAttributeKeys, isSecretHash, stripSessionReservedAttributes, stripUserReservedAttributes } from "./sanitize";

/** A non-null column holding `Data`, as required of the base columns. */
type NotNullColumn<Data> = SQLiteColumn<{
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
}>;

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
 * A SQLite session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 */
export type SQLiteSessionTable = SQLiteTableWithColumns<{
	dialect: "sqlite";
	columns: SessionColumns;
	schema: any;
	name: any;
}>;

/**
 * A SQLite user table definition.
 *
 * Requires a base `id` column; any additional columns are treated as user
 * attributes.
 */
export type SQLiteUserTable = SQLiteTableWithColumns<{
	dialect: "sqlite";
	columns: UserColumns;
	schema: any;
	name: any;
}>;

export function createSQLiteAdapter<S extends Attributes, U extends Attributes>(
	db: SQLiteAsyncDatabase<any, any, any>,
	sessionTable: SQLiteSessionTable,
	userTable: SQLiteUserTable
): Adapter<S, U> {
	return new SQLiteCoreAdapter<S, U>(db, sessionTable, userTable);
}

class SQLiteCoreAdapter<S extends Attributes, U extends Attributes> implements Adapter<S, U> {
	private db: SQLiteAsyncDatabase<any, any, any>;
	private sessionTable: SQLiteSessionTable;
	private userTable: SQLiteUserTable;
	// Attribute names of the users table that can be looked up by a unique value.
	private uniqueUserKeys: Set<string>;

	constructor(db: SQLiteAsyncDatabase<any, any, any>, sessionTable: SQLiteSessionTable, userTable: SQLiteUserTable) {
		this.db = db;
		this.sessionTable = sessionTable;
		this.userTable = userTable;
		this.uniqueUserKeys = findUniqueAttributeKeys({
			...getTableConfig(userTable),
			columns: getTableColumns(userTable),
		});
	}

	async insertSession(session: DatabaseSession<S["insert"]>): Promise<DatabaseSession<S["select"]>> {
		return Promise.resolve(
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
		).then(([row]) => {
			if (!row) throw new Error("Failed to retrieve inserted session");
			return mapRowToSession<S["select"]>(row);
		});
	}

	async updateSessionbyId(sessionId: string, session: SessionUpdate<S>): Promise<void> {
		const values: Record<string, unknown> = {
			...stripSessionReservedAttributes(session.attributes),
		};
		if (session.secretHash !== undefined) values.secretHash = session.secretHash;
		if (session.createdAt !== undefined) values.createdAt = session.createdAt;
		if (session.lastVerifiedAt !== undefined) values.lastVerifiedAt = session.lastVerifiedAt;

		if (Object.keys(values).length === 0) return undefined;

		return Promise.resolve(this.db.update(this.sessionTable).set(values).where(eq(this.sessionTable.id, sessionId)).run()).then(() => undefined);
	}

	async deleteSessionById(userId: string, sessionId: string): Promise<boolean> {
		return Promise.resolve(
			this.db
				.delete(this.sessionTable)
				.where(and(eq(this.sessionTable.id, sessionId), eq(this.sessionTable.userId, userId)))
				.returning({ id: this.sessionTable.id })
				.all()
		).then((deleted) => deleted.length > 0);
	}

	async deleteSessionsByUserId(userId: string): Promise<boolean> {
		return Promise.resolve(
			this.db.delete(this.sessionTable).where(eq(this.sessionTable.userId, userId)).returning({ id: this.sessionTable.id }).all()
		).then((deleted) => deleted.length > 0);
	}

	async deleteExpiredSessions(olderThan: Date): Promise<number> {
		return Promise.resolve(
			this.db.delete(this.sessionTable).where(lte(this.sessionTable.lastVerifiedAt, olderThan)).returning({ id: this.sessionTable.id }).all()
		).then((deleted) => deleted.length);
	}

	async findSessionsByUserId(userId: string): Promise<DatabaseSession<S["select"]>[]> {
		return Promise.resolve(this.db.select().from(this.sessionTable).where(eq(this.sessionTable.userId, userId)).all()).then((rows) =>
			rows.map((row) => mapRowToSession<S["select"]>(row))
		);
	}

	async insertUser(user: DatabaseUser<U["insert"]>): Promise<DatabaseUser<U["select"]>> {
		return Promise.resolve(
			this.db
				.insert(this.userTable)
				.values({
					id: user.id,
					...stripUserReservedAttributes(user.attributes),
				})
				.returning()
				.all()
		).then(([row]) => {
			if (!row) throw new Error("Failed to retrieve inserted user");
			return mapRowToUser<U["select"]>(row);
		});
	}

	async findUserById(userId: string): Promise<DatabaseUser<U["select"]> | null> {
		return Promise.resolve(this.db.select().from(this.userTable).where(eq(this.userTable.id, userId)).get()).then((row) => {
			if (!row) return null;
			return mapRowToUser<U["select"]>(row);
		});
	}

	async findUserByUniqueId(key: string, value: unknown): Promise<DatabaseUser<U["select"]> | null> {
		if (!this.uniqueUserKeys.has(key)) {
			throw new Error(`"${key}" is not a unique, non-primary attribute of the users table`);
		}
		const column = (getTableColumns(this.userTable) as Record<string, SQLiteColumn | undefined>)[key];
		if (!column) {
			throw new Error(`"${key}" is not a column of the users table`);
		}
		const row = await this.db.select().from(this.userTable).where(eq(column, value)).get();
		return row ? mapRowToUser<U["select"]>(row) : null;
	}

	async updateUserbyId(userId: string, user: UserUpdate<U>): Promise<void> {
		const values = stripUserReservedAttributes(user.attributes);
		if (Object.keys(values).length === 0) return undefined;

		return Promise.resolve(this.db.update(this.userTable).set(values).where(eq(this.userTable.id, userId)).run()).then(() => undefined);
	}

	async deleteUserById(userId: string): Promise<void> {
		return Promise.resolve(this.db.delete(this.userTable).where(eq(this.userTable.id, userId)).run()).then(() => undefined);
	}

	async findSessionWithUserById(sessionId: string): Promise<{ session: DatabaseSession<S["select"]>; user: DatabaseUser<U["select"]> } | null> {
		return Promise.resolve(
			this.db
				.select()
				.from(this.sessionTable)
				.innerJoin(this.userTable, eq(this.sessionTable.userId, this.userTable.id))
				.where(eq(this.sessionTable.id, sessionId))
				.get()
		).then((row) => {
			const result = row as Record<string, Record<string, unknown>> | undefined;
			if (!result) return null;

			const sessionTableName = getTableName(this.sessionTable);
			const userTableName = getTableName(this.userTable);

			const sessionRow = result[sessionTableName];
			const userRow = result[userTableName];
			if (!sessionRow || !userRow) return null;

			// Fail closed: a misconfigured (non-binary) secretHash column can
			// never match a real secret, so treat the session as invalid. This
			// keeps "existing session with bad hash" indistinguishable from
			// "session not found", which an error path would otherwise expose.
			if (!isSecretHash(sessionRow.secretHash)) {
				return null;
			}

			const dbSession = mapRowToSession<S["select"]>(sessionRow);
			const dbUser = mapRowToUser<U["select"]>(userRow);

			return { session: dbSession, user: dbUser };
		});
	}
}

type Row = Record<string, unknown>;

function mapRowToSession<A extends object>(row: Row): DatabaseSession<A> {
	const { id, userId, secretHash, createdAt, lastVerifiedAt, ...attributes } = row;
	return {
		id: id as string,
		userId: userId as string,
		secretHash: secretHash as Uint8Array,
		createdAt: createdAt as Date,
		lastVerifiedAt: lastVerifiedAt as Date,
		attributes: attributes as A,
	};
}

function mapRowToUser<A extends object>(row: Row): DatabaseUser<A> {
	const { id, ...attributes } = row;
	return {
		id: id as string,
		attributes: attributes as A,
	};
}
