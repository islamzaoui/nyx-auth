import {
	type Adapter,
	AdapterError,
	type Attributes,
	type DatabaseSession,
	type DatabaseUser,
	type SessionUpdate,
	type UserUpdate,
} from "@nyx-auth/core";
import { eq, getTableName, lte } from "drizzle-orm";
import type { MySqlAsyncDatabase, MySqlColumn, MySqlTableWithColumns } from "drizzle-orm/mysql-core";
import { isSecretHash, stripSessionReservedAttributes, stripUserReservedAttributes } from "./sanitize";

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
	userTable: MySQLUserTable
): Adapter<S, U> {
	return new MySQLCoreAdapter<S, U>(db, sessionTable, userTable);
}

class MySQLCoreAdapter<S extends Attributes, U extends Attributes> implements Adapter<S, U> {
	private db: MySqlAsyncDatabase<any, any>;
	private sessionTable: MySQLSessionTable;
	private userTable: MySQLUserTable;

	constructor(db: MySqlAsyncDatabase<any, any>, sessionTable: MySQLSessionTable, userTable: MySQLUserTable) {
		this.db = db;
		this.sessionTable = sessionTable;
		this.userTable = userTable;
	}

	async insertSession(session: DatabaseSession<S["insert"]>): Promise<DatabaseSession<S["select"]> | AdapterError> {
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
			.then((row) => mapRowToSession<S["select"]>(row))
			.catch((cause) => new AdapterError({ operation: "insertSession", cause }));
	}

	async updateSessionbyId(sessionId: string, session: SessionUpdate<S>): Promise<undefined | AdapterError> {
		const values: Record<string, unknown> = {
			...stripSessionReservedAttributes(session.attributes),
		};
		if (session.secretHash !== undefined) values.secretHash = session.secretHash;
		if (session.createdAt !== undefined) values.createdAt = session.createdAt;
		if (session.lastVerifiedAt !== undefined) values.lastVerifiedAt = session.lastVerifiedAt;

		if (Object.keys(values).length === 0) return undefined;

		return this.db
			.update(this.sessionTable)
			.set(values)
			.where(eq(this.sessionTable.id, sessionId))
			.then(() => undefined)
			.catch((cause) => new AdapterError({ operation: "updateSessionbyId", cause }));
	}

	async deleteSessionById(sessionId: string): Promise<boolean | AdapterError> {
		return this.db
			.delete(this.sessionTable)
			.where(eq(this.sessionTable.id, sessionId))
			.then((result) => affectedRows(result) > 0)
			.catch((cause) => new AdapterError({ operation: "deleteSessionById", cause }));
	}

	async deleteSessionsByUserId(userId: string): Promise<boolean | AdapterError> {
		return this.db
			.delete(this.sessionTable)
			.where(eq(this.sessionTable.userId, userId))
			.then((result) => affectedRows(result) > 0)
			.catch((cause) => new AdapterError({ operation: "deleteSessionsByUserId", cause }));
	}

	async deleteExpiredSessions(olderThan: Date): Promise<number | AdapterError> {
		return this.db
			.delete(this.sessionTable)
			.where(lte(this.sessionTable.lastVerifiedAt, olderThan))
			.then((result) => affectedRows(result))
			.catch((cause) => new AdapterError({ operation: "deleteExpiredSessions", cause }));
	}

	async insertUser(user: DatabaseUser<U["insert"]>): Promise<DatabaseUser<U["select"]> | AdapterError> {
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
			.then((row) => mapRowToUser<U["select"]>(row))
			.catch((cause) => new AdapterError({ operation: "insertUser", cause }));
	}

	async findUserById(userId: string): Promise<DatabaseUser<U["select"]> | null | AdapterError> {
		return this.db
			.select()
			.from(this.userTable)
			.where(eq(this.userTable.id, userId))
			.limit(1)
			.then(([row]) => {
				if (!row) return null;
				return mapRowToUser<U["select"]>(row);
			})
			.catch((cause) => new AdapterError({ operation: "findUserById", cause }));
	}

	async updateUserbyId(userId: string, user: UserUpdate<U>): Promise<undefined | AdapterError> {
		const values = stripUserReservedAttributes(user.attributes);
		if (Object.keys(values).length === 0) return undefined;

		return this.db
			.update(this.userTable)
			.set(values)
			.where(eq(this.userTable.id, userId))
			.then(() => undefined)
			.catch((cause) => new AdapterError({ operation: "updateUserbyId", cause }));
	}

	async deleteUserById(userId: string): Promise<undefined | AdapterError> {
		return this.db
			.delete(this.userTable)
			.where(eq(this.userTable.id, userId))
			.then(() => undefined)
			.catch((cause) => new AdapterError({ operation: "deleteUserById", cause }));
	}

	async findSessionWithUserById(
		sessionId: string
	): Promise<{ session: DatabaseSession<S["select"]>; user: DatabaseUser<U["select"]> } | null | AdapterError> {
		return this.db
			.select()
			.from(this.sessionTable)
			.innerJoin(this.userTable, eq(this.sessionTable.userId, this.userTable.id))
			.where(eq(this.sessionTable.id, sessionId))
			.limit(1)
			.then((rows) => {
				const [row] = rows as Record<string, Record<string, unknown>>[];
				if (!row) return null;

				const sessionTableName = getTableName(this.sessionTable);
				const userTableName = getTableName(this.userTable);

				const sessionRow = row[sessionTableName];
				const userRow = row[userTableName];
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
			})
			.catch((cause) => new AdapterError({ operation: "findSessionWithUserById", cause }));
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
