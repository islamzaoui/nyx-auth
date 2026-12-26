import type {
	Adapter,
	Attributes,
	DatabaseSession,
	DatabaseSessionUpdate,
	DatabaseSessionWithUser,
	DatabaseUser,
	DatabaseUserUpdate,
	SessionExpiryCutoffs,
} from "@nyx-auth/core";
import type { Column, ColumnBaseConfig } from "drizzle-orm";
import { eq, lte, or } from "drizzle-orm";
import type { SQLiteAsyncDatabase, SQLiteColumn, SQLiteTableWithColumns } from "drizzle-orm/sqlite-core";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { stripSessionReservedAttributes, stripUserReservedAttributes } from "../utils/attributes";
import { toAdapterError } from "../utils/errors";
import type { SessionColumns, UserColumns } from "../utils/rows";
import { mapJoinedRow, mapRowToSession, mapRowToUser } from "../utils/rows";
import { getUniqueColumn, uniqueColumns } from "../utils/unique";

/** A `NOT NULL` column holding `Data`. */
type RequiredColumn<Data> = SQLiteColumn<ColumnBaseConfig<any> & { data: Data; notNull: true }>;

/**
 * A SQLite session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 */
export type SQLiteSessionTable = SQLiteTableWithColumns<{
	dialect: "sqlite";
	isAlias: boolean;
	columns: { [Key in keyof SessionColumns]: RequiredColumn<SessionColumns[Key]> };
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
	isAlias: boolean;
	columns: { [Key in keyof UserColumns]: RequiredColumn<UserColumns[Key]> };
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
	private uniqueUserColumns: Map<string, Column> | undefined;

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

	async updateSessionbyId(sessionId: string, session: DatabaseSessionUpdate<A["insert"]>): Promise<void> {
		const values = stripSessionReservedAttributes(session.attributes);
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

	async deleteExpiredSessions(cutoffs: SessionExpiryCutoffs): Promise<number> {
		const expired = or(
			cutoffs.lastVerifiedAt && lte(this.sessionTable.lastVerifiedAt, cutoffs.lastVerifiedAt),
			cutoffs.createdAt && lte(this.sessionTable.createdAt, cutoffs.createdAt)
		);
		// Without a condition, the query would delete every session
		if (!expired) return 0;

		return Promise.resolve()
			.then(() => this.db.delete(this.sessionTable).where(expired).returning({ id: this.sessionTable.id }).all())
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

	async findUserByUnique(field: string, value: unknown): Promise<DatabaseUser<UA["select"]> | null> {
		// Read on first use, as the config may reference tables that are not defined yet at construction
		this.uniqueUserColumns ??= uniqueColumns(this.userTable, getTableConfig(this.userTable));
		const column = getUniqueColumn(this.userTable, this.uniqueUserColumns, field);

		return Promise.resolve()
			.then(() => this.db.select().from(this.userTable).where(eq(column, value)).get())
			.then((row) => {
				if (!row) return null;
				return mapRowToUser<UA["select"]>(row);
			})
			.catch((cause) => {
				throw toAdapterError("sqlite", "findUserByUnique", cause);
			});
	}

	async updateUserbyId(userId: string, user: DatabaseUserUpdate<UA["insert"]>): Promise<void> {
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

	async findSessionWithUserById(sessionId: string): Promise<DatabaseSessionWithUser<A["select"], UA["select"]> | null> {
		return Promise.resolve()
			.then(() =>
				this.db
					.select({ session: this.sessionTable, user: this.userTable })
					.from(this.sessionTable)
					.innerJoin(this.userTable, eq(this.sessionTable.userId, this.userTable.id))
					.where(eq(this.sessionTable.id, sessionId))
					.get()
			)
			.then((row) => (row ? mapJoinedRow<A["select"], UA["select"]>(row) : null))
			.catch((cause) => {
				throw toAdapterError("sqlite", "findSessionWithUserById", cause);
			});
	}
}
