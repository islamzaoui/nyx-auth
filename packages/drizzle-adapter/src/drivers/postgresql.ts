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
import type { PgAsyncDatabase, PgColumn, PgTableWithColumns } from "drizzle-orm/pg-core";
import { isSecretHash, stripSessionReservedAttributes, stripUserReservedAttributes } from "./sanitize";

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
	private db: PgAsyncDatabase<any, any>;
	private sessionTable: PgSessionTable;
	private userTable: PgUserTable;

	constructor(db: PgAsyncDatabase<any, any>, sessionTable: PgSessionTable, userTable: PgUserTable) {
		this.db = db;
		this.sessionTable = sessionTable;
		this.userTable = userTable;
	}

	async insertSession(session: DatabaseSession<S["insert"]>): Promise<DatabaseSession<S["select"]> | AdapterError> {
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
			.then(([row]) =>
				row
					? mapRowToSession<S["select"]>(row)
					: new AdapterError({ operation: "insertSession", cause: new Error("Failed to retrieve inserted session") })
			)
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
			.returning({ id: this.sessionTable.id })
			.then((deleted) => deleted.length > 0)
			.catch((cause) => new AdapterError({ operation: "deleteSessionById", cause }));
	}

	async deleteSessionsByUserId(userId: string): Promise<boolean | AdapterError> {
		return this.db
			.delete(this.sessionTable)
			.where(eq(this.sessionTable.userId, userId))
			.returning({ id: this.sessionTable.id })
			.then((deleted) => deleted.length > 0)
			.catch((cause) => new AdapterError({ operation: "deleteSessionsByUserId", cause }));
	}

	async deleteExpiredSessions(olderThan: Date): Promise<number | AdapterError> {
		return this.db
			.delete(this.sessionTable)
			.where(lte(this.sessionTable.lastVerifiedAt, olderThan))
			.returning({ id: this.sessionTable.id })
			.then((deleted) => deleted.length)
			.catch((cause) => new AdapterError({ operation: "deleteExpiredSessions", cause }));
	}

	async insertUser(user: DatabaseUser<U["insert"]>): Promise<DatabaseUser<U["select"]> | AdapterError> {
		return this.db
			.insert(this.userTable)
			.values({
				id: user.id,
				...stripUserReservedAttributes(user.attributes),
			})
			.returning()
			.then(([row]) =>
				row ? mapRowToUser<U["select"]>(row) : new AdapterError({ operation: "insertUser", cause: new Error("Failed to retrieve inserted user") })
			)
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
