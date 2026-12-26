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
import type { MySqlAsyncDatabase, MySqlColumn, MySqlTableWithColumns } from "drizzle-orm/mysql-core";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { stripSessionReservedAttributes, stripUserReservedAttributes } from "../utils/attributes";
import { toAdapterError } from "../utils/errors";
import type { SessionColumns, UserColumns } from "../utils/rows";
import { mapJoinedRow, mapRowToSession, mapRowToUser } from "../utils/rows";
import { getUniqueColumn, uniqueColumns } from "../utils/unique";

/** A `NOT NULL` column holding `Data`. */
type RequiredColumn<Data> = MySqlColumn<ColumnBaseConfig<any> & { data: Data; notNull: true }, any>;

/**
 * A MySQL session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 */
export type MySQLSessionTable = MySqlTableWithColumns<{
	dialect: "mysql";
	isAlias: boolean;
	columns: { [Key in keyof SessionColumns]: RequiredColumn<SessionColumns[Key]> };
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
	isAlias: boolean;
	columns: { [Key in keyof UserColumns]: RequiredColumn<UserColumns[Key]> };
	schema: any;
	name: any;
}>;

export function createMySQLAdapter<A extends Attributes, UA extends Attributes>(
	db: MySqlAsyncDatabase<any, any>,
	sessionTable: MySQLSessionTable,
	userTable: MySQLUserTable
): Adapter<A, UA> {
	return new MySQLCoreAdapter<A, UA>(db, sessionTable, userTable);
}

class MySQLCoreAdapter<A extends Attributes, UA extends Attributes> implements Adapter<A, UA> {
	private db: MySqlAsyncDatabase<any, any>;
	private sessionTable: MySQLSessionTable;
	private userTable: MySQLUserTable;
	private uniqueUserColumns: Map<string, Column> | undefined;

	constructor(db: MySqlAsyncDatabase<any, any>, sessionTable: MySQLSessionTable, userTable: MySQLUserTable) {
		this.db = db;
		this.sessionTable = sessionTable;
		this.userTable = userTable;
	}

	async insertSession(session: DatabaseSession<A["insert"]>): Promise<DatabaseSession<A["select"]>> {
		// MySQL has no RETURNING, so the inserted row is read back. The
		// read-back is done inside the same transaction so a concurrent
		// delete or replica lag cannot make it miss the inserted row.
		return this.db
			.transaction(async (tx) => {
				await tx.insert(this.sessionTable).values({
					id: session.id,
					userId: session.userId,
					secretHash: session.secretHash,
					createdAt: session.createdAt,
					lastVerifiedAt: session.lastVerifiedAt,
					...stripSessionReservedAttributes(session.attributes),
				});
				const [inserted] = await tx.select().from(this.sessionTable).where(eq(this.sessionTable.id, session.id)).limit(1);
				if (!inserted) {
					throw new Error("Failed to retrieve inserted session");
				}
				return inserted;
			})
			.then((row) => mapRowToSession<A["select"]>(row))
			.catch((cause) => {
				throw toAdapterError("mysql", "insertSession", cause);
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
				throw toAdapterError("mysql", "updateSessionbyId", cause);
			});
	}

	async deleteSessionById(sessionId: string): Promise<boolean> {
		return this.db
			.delete(this.sessionTable)
			.where(eq(this.sessionTable.id, sessionId))
			.then((result) => affectedRows(result) > 0)
			.catch((cause) => {
				throw toAdapterError("mysql", "deleteSessionById", cause);
			});
	}

	async deleteSessionsByUserId(userId: string): Promise<boolean> {
		return this.db
			.delete(this.sessionTable)
			.where(eq(this.sessionTable.userId, userId))
			.then((result) => affectedRows(result) > 0)
			.catch((cause) => {
				throw toAdapterError("mysql", "deleteSessionsByUserId", cause);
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
			.then((result) => affectedRows(result))
			.catch((cause) => {
				throw toAdapterError("mysql", "deleteExpiredSessions", cause);
			});
	}

	async insertUser(user: DatabaseUser<UA["insert"]>): Promise<DatabaseUser<UA["select"]>> {
		return this.db
			.transaction(async (tx) => {
				await tx.insert(this.userTable).values({
					id: user.id,
					...stripUserReservedAttributes(user.attributes),
				});
				const [inserted] = await tx.select().from(this.userTable).where(eq(this.userTable.id, user.id)).limit(1);
				if (!inserted) {
					throw new Error("Failed to retrieve inserted user");
				}
				return inserted;
			})
			.then((row) => mapRowToUser<UA["select"]>(row))
			.catch((cause) => {
				throw toAdapterError("mysql", "insertUser", cause);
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
				throw toAdapterError("mysql", "findUserById", cause);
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
				throw toAdapterError("mysql", "findUserByUnique", cause);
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
				throw toAdapterError("mysql", "updateUserbyId", cause);
			});
	}

	async deleteUserById(userId: string): Promise<void> {
		return this.db
			.delete(this.userTable)
			.where(eq(this.userTable.id, userId))
			.then(() => {})
			.catch((cause) => {
				throw toAdapterError("mysql", "deleteUserById", cause);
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
				throw toAdapterError("mysql", "findSessionWithUserById", cause);
			});
	}
}

// MySQL drivers report affected rows differently: the mysql2 driver returns a
// `[ResultSetHeader, FieldPacket[]]` tuple (affectedRows on the header), while
// other drivers (e.g. PlanetScale) return a plain object with `affectedRows`
// or `rowsAffected`. Normalize both shapes so delete results are correct
// regardless of the driver.
export function affectedRows(result: unknown): number {
	const header: unknown = Array.isArray(result) ? result[0] : result;
	if (typeof header !== "object" || header === null) return 0;
	if ("affectedRows" in header && typeof header.affectedRows === "number") return header.affectedRows;
	if ("rowsAffected" in header && typeof header.rowsAffected === "number") return header.rowsAffected;
	return 0;
}
