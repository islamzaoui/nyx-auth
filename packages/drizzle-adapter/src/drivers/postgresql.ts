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
import type { PgAsyncDatabase, PgColumn, PgTableWithColumns } from "drizzle-orm/pg-core";
import { getTableConfig } from "drizzle-orm/pg-core";
import { stripSessionReservedAttributes, stripUserReservedAttributes } from "../utils/attributes";
import { toAdapterError } from "../utils/errors";
import type { SessionColumns, UserColumns } from "../utils/rows";
import { mapJoinedRow, mapRowToSession, mapRowToUser } from "../utils/rows";
import { getUniqueColumn, uniqueColumns } from "../utils/unique";

/** A `NOT NULL` column holding `Data`. */
type RequiredColumn<Data> = PgColumn<any, ColumnBaseConfig<any> & { data: Data; notNull: true }, any>;

/**
 * A PostgreSQL session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 */
export type PgSessionTable = PgTableWithColumns<{
	dialect: "pg";
	isAlias: boolean;
	columns: { [Key in keyof SessionColumns]: RequiredColumn<SessionColumns[Key]> };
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
	isAlias: boolean;
	columns: { [Key in keyof UserColumns]: RequiredColumn<UserColumns[Key]> };
	schema: any;
	name: any;
}>;

export function createPostgresAdapter<A extends Attributes, UA extends Attributes>(
	db: PgAsyncDatabase<any, any>,
	sessionTable: PgSessionTable,
	userTable: PgUserTable
): Adapter<A, UA> {
	return new PostgresCoreAdapter<A, UA>(db, sessionTable, userTable);
}

class PostgresCoreAdapter<A extends Attributes, UA extends Attributes> implements Adapter<A, UA> {
	private db: PgAsyncDatabase<any, any>;
	private sessionTable: PgSessionTable;
	private userTable: PgUserTable;
	private uniqueUserColumns: Map<string, Column> | undefined;

	constructor(db: PgAsyncDatabase<any, any>, sessionTable: PgSessionTable, userTable: PgUserTable) {
		this.db = db;
		this.sessionTable = sessionTable;
		this.userTable = userTable;
	}

	async insertSession(session: DatabaseSession<A["insert"]>): Promise<DatabaseSession<A["select"]>> {
		return this.db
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
			.then(([row]) => {
				if (!row) throw new Error("Failed to retrieve inserted session");
				return mapRowToSession<A["select"]>(row);
			})
			.catch((cause) => {
				throw toAdapterError("postgres", "insertSession", cause);
			});
	}

	async updateSessionbyId(sessionId: string, session: DatabaseSessionUpdate<A["insert"]>): Promise<void> {
		const values = stripSessionReservedAttributes(session.attributes);
		if (session.lastVerifiedAt !== undefined) values.lastVerifiedAt = session.lastVerifiedAt;

		if (Object.keys(values).length === 0) return;

		return this.db
			.update(this.sessionTable)
			.set(values)
			.where(eq(this.sessionTable.id, sessionId))
			.then(() => {})
			.catch((cause) => {
				throw toAdapterError("postgres", "updateSessionbyId", cause);
			});
	}

	async deleteSessionById(sessionId: string): Promise<boolean> {
		return this.db
			.delete(this.sessionTable)
			.where(eq(this.sessionTable.id, sessionId))
			.returning({ id: this.sessionTable.id })
			.then((deleted) => deleted.length > 0)
			.catch((cause) => {
				throw toAdapterError("postgres", "deleteSessionById", cause);
			});
	}

	async deleteSessionsByUserId(userId: string): Promise<boolean> {
		return this.db
			.delete(this.sessionTable)
			.where(eq(this.sessionTable.userId, userId))
			.returning({ id: this.sessionTable.id })
			.then((deleted) => deleted.length > 0)
			.catch((cause) => {
				throw toAdapterError("postgres", "deleteSessionsByUserId", cause);
			});
	}

	async deleteExpiredSessions(cutoffs: SessionExpiryCutoffs): Promise<number> {
		const expired = or(
			cutoffs.lastVerifiedAt && lte(this.sessionTable.lastVerifiedAt, cutoffs.lastVerifiedAt),
			cutoffs.createdAt && lte(this.sessionTable.createdAt, cutoffs.createdAt)
		);
		// Without a condition, the query would delete every session
		if (!expired) return 0;

		return this.db
			.delete(this.sessionTable)
			.where(expired)
			.returning({ id: this.sessionTable.id })
			.then((deleted) => deleted.length)
			.catch((cause) => {
				throw toAdapterError("postgres", "deleteExpiredSessions", cause);
			});
	}

	async insertUser(user: DatabaseUser<UA["insert"]>): Promise<DatabaseUser<UA["select"]>> {
		return this.db
			.insert(this.userTable)
			.values({
				id: user.id,
				...stripUserReservedAttributes(user.attributes),
			})
			.returning()
			.then(([row]) => {
				if (!row) throw new Error("Failed to retrieve inserted user");
				return mapRowToUser<UA["select"]>(row);
			})
			.catch((cause) => {
				throw toAdapterError("postgres", "insertUser", cause);
			});
	}

	async findUserById(userId: string): Promise<DatabaseUser<UA["select"]> | null> {
		return this.db
			.select()
			.from(this.userTable)
			.where(eq(this.userTable.id, userId))
			.limit(1)
			.then(([row]) => {
				if (!row) return null;
				return mapRowToUser<UA["select"]>(row);
			})
			.catch((cause) => {
				throw toAdapterError("postgres", "findUserById", cause);
			});
	}

	async findUserByUnique(field: string, value: unknown): Promise<DatabaseUser<UA["select"]> | null> {
		// Read on first use, as the config may reference tables that are not defined yet at construction
		this.uniqueUserColumns ??= uniqueColumns(this.userTable, getTableConfig(this.userTable));
		const column = getUniqueColumn(this.userTable, this.uniqueUserColumns, field);

		return this.db
			.select()
			.from(this.userTable)
			.where(eq(column, value))
			.limit(1)
			.then(([row]) => {
				if (!row) return null;
				return mapRowToUser<UA["select"]>(row);
			})
			.catch((cause) => {
				throw toAdapterError("postgres", "findUserByUnique", cause);
			});
	}

	async updateUserbyId(userId: string, user: DatabaseUserUpdate<UA["insert"]>): Promise<void> {
		const values = stripUserReservedAttributes(user.attributes);
		if (Object.keys(values).length === 0) return;

		return this.db
			.update(this.userTable)
			.set(values)
			.where(eq(this.userTable.id, userId))
			.then(() => {})
			.catch((cause) => {
				throw toAdapterError("postgres", "updateUserbyId", cause);
			});
	}

	async deleteUserById(userId: string): Promise<void> {
		return this.db
			.delete(this.userTable)
			.where(eq(this.userTable.id, userId))
			.then(() => {})
			.catch((cause) => {
				throw toAdapterError("postgres", "deleteUserById", cause);
			});
	}

	async findSessionWithUserById(sessionId: string): Promise<DatabaseSessionWithUser<A["select"], UA["select"]> | null> {
		return this.db
			.select({ session: this.sessionTable, user: this.userTable })
			.from(this.sessionTable)
			.innerJoin(this.userTable, eq(this.sessionTable.userId, this.userTable.id))
			.where(eq(this.sessionTable.id, sessionId))
			.limit(1)
			.then(([row]) => (row ? mapJoinedRow<A["select"], UA["select"]>(row) : null))
			.catch((cause) => {
				throw toAdapterError("postgres", "findSessionWithUserById", cause);
			});
	}
}
