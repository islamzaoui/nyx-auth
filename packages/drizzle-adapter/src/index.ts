/**
 * @packageDocumentation
 *
 * Drizzle ORM adapter for {@link "@nyx-auth/core"!Nyx}.
 *
 * Supports SQLite, PostgreSQL and MySQL. Pick the factory matching your
 * database — each one infers your session/user attribute types from your
 * table definitions, so no explicit generics are needed.
 *
 * ### Installation
 *
 * ```sh
 * bun add @nyx-auth/core @nyx-auth/drizzle-adapter drizzle-orm
 * ```
 *
 * ### SQLite example
 *
 * ```ts
 * import { Nyx } from "@nyx-auth/core";
 * import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";
 * import { db } from "./db";
 * import { sessions, users } from "./db/schema";
 *
 * export const nyx = new Nyx({
 * 	adapter: DrizzleAdapter.sqlite({ db, tables: { sessions, users } }),
 * 	user: {
 * 		mapUserAttributes: (attributes) => ({
 * 			email: attributes.email,
 * 		}),
 * 	},
 * 	session: {
 * 		mapSessionAttributes: (attributes) => ({
 * 			ipAddress: attributes.ipAddress,
 * 		}),
 * 	},
 * });
 * ```
 */
import {
	type Adapter,
	AdapterError,
	type Attributes,
	type DatabaseSession,
	type DatabaseUser,
	type SessionUpdate,
	type UserUniqueKey,
	type UserUpdate,
} from "@nyx-auth/core";
import { getTableName } from "drizzle-orm";
import type { MySqlAsyncDatabase } from "drizzle-orm/mysql-core";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import { createMySQLAdapter, type MySQLSessionTable, type MySQLUserTable } from "./drivers/mysql";
import { createPostgresAdapter, type PgSessionTable, type PgUserTable } from "./drivers/postgresql";
import { assertSessionTableColumns } from "./drivers/shared";
import { createSQLiteAdapter, type SQLiteSessionTable, type SQLiteUserTable } from "./drivers/sqlite";

export type { MySQLSessionTable, MySQLUserTable, PgSessionTable, PgUserTable, SQLiteSessionTable, SQLiteUserTable };

type SessionBaseColumn = "id" | "userId" | "secretHash" | "createdAt" | "lastVerifiedAt";
type UserBaseColumn = "id";

type OmitKeys<T, K extends string> = { [P in keyof T as P extends K ? never : P]: T[P] };

/**
 * Derives the attribute shapes of a drizzle table: every column except the
 * `Base` ones managed by nyx-auth, as selected (`select`) and as inserted
 * (`insert`, so defaulted and nullable columns stay optional).
 */
type InferAttributes<T extends { $inferSelect: object; $inferInsert: object }, Base extends string> = {
	select: OmitKeys<T["$inferSelect"], Base>;
	insert: OmitKeys<T["$inferInsert"], Base>;
};

type SessionAttributesOf<T extends SQLiteSessionTable | PgSessionTable | MySQLSessionTable> = InferAttributes<T, SessionBaseColumn>;
type UserAttributesOf<T extends SQLiteUserTable | PgUserTable | MySQLUserTable> = InferAttributes<T, UserBaseColumn>;

type DrizzleAdapterConfig =
	| {
			dialect: "sqlite";
			db: SQLiteAsyncDatabase<any, any, any>;
			tables: { sessions: SQLiteSessionTable; users: SQLiteUserTable };
	  }
	| {
			dialect: "postgres";
			db: PgAsyncDatabase<any, any>;
			tables: { sessions: PgSessionTable; users: PgUserTable };
	  }
	| {
			dialect: "mysql";
			db: MySqlAsyncDatabase<any, any>;
			tables: { sessions: MySQLSessionTable; users: MySQLUserTable };
	  };

/**
 * A Drizzle ORM {@link Adapter} for nyx-auth.
 *
 * Use the static factories {@link DrizzleAdapter.sqlite},
 * {@link DrizzleAdapter.postgres} and {@link DrizzleAdapter.mysql} instead of
 * the constructor — they infer your attribute types from your table
 * definitions.
 *
 * @typeParam S - Session {@link Attributes}, inferred from the session table.
 * @typeParam U - User {@link Attributes}, inferred from the user table.
 */
export class DrizzleAdapter<S extends Attributes = Attributes, U extends Attributes = Attributes> implements Adapter<S, U> {
	private readonly driver: Adapter<S, U>;

	/**
	 * Creates a drizzle adapter for the given database and tables.
	 *
	 * Prefer the static factories ({@link DrizzleAdapter.sqlite},
	 * {@link DrizzleAdapter.postgres}, {@link DrizzleAdapter.mysql}), which
	 * infer the session and user attribute types from your table definitions.
	 *
	 * @param config - The dialect, database instance and tables to use.
	 * @throws {AdapterError} with code `INVALID_OPTIONS` if both tables have the same name, if
	 * `secretHash` is not a binary column, or if `createdAt`/`lastVerifiedAt` do not map to a `Date`.
	 */
	constructor(config: DrizzleAdapterConfig) {
		if (getTableName(config.tables.sessions) === getTableName(config.tables.users)) {
			throw new AdapterError(
				"INVALID_OPTIONS",
				`DrizzleAdapter: sessions and users tables must have distinct names, both are named "${getTableName(config.tables.sessions)}"`
			);
		}
		assertSessionTableColumns(config.tables.sessions);
		if (config.dialect === "sqlite") {
			this.driver = createSQLiteAdapter<S, U>(config.db, config.tables.sessions, config.tables.users);
		} else if (config.dialect === "postgres") {
			this.driver = createPostgresAdapter<S, U>(config.db, config.tables.sessions, config.tables.users);
		} else {
			this.driver = createMySQLAdapter<S, U>(config.db, config.tables.sessions, config.tables.users);
		}
	}

	/**
	 * Creates a SQLite adapter. The session and user attribute types are
	 * inferred from your table definitions.
	 *
	 * ### Example
	 *
	 * ```ts
	 * import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";
	 * import { db } from "./db";
	 * import { sessions, users } from "./db/schema";
	 *
	 * const adapter = DrizzleAdapter.sqlite({ db, tables: { sessions, users } });
	 * ```
	 *
	 * @param config - The database instance and session/user tables.
	 * @typeParam T - The session table type.
	 * @typeParam U - The user table type.
	 * @returns A `DrizzleAdapter` typed to the tables' attributes.
	 */
	static sqlite<T extends SQLiteSessionTable, U extends SQLiteUserTable>(config: {
		db: SQLiteAsyncDatabase<any, any, any>;
		tables: { sessions: T; users: U };
	}): DrizzleAdapter<SessionAttributesOf<T>, UserAttributesOf<U>> {
		return new DrizzleAdapter({ dialect: "sqlite", ...config } as DrizzleAdapterConfig) as DrizzleAdapter<
			SessionAttributesOf<T>,
			UserAttributesOf<U>
		>;
	}

	/**
	 * Creates a PostgreSQL adapter. The session and user attribute types are
	 * inferred from your table definitions.
	 *
	 * ### Example
	 *
	 * ```ts
	 * import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";
	 * import { db } from "./db";
	 * import { sessions, users } from "./db/schema";
	 *
	 * const adapter = DrizzleAdapter.postgres({ db, tables: { sessions, users } });
	 * ```
	 *
	 * @param config - The database instance and session/user tables.
	 * @typeParam T - The session table type.
	 * @typeParam U - The user table type.
	 * @returns A `DrizzleAdapter` typed to the tables' attributes.
	 */
	static postgres<T extends PgSessionTable, U extends PgUserTable>(config: {
		db: PgAsyncDatabase<any, any>;
		tables: { sessions: T; users: U };
	}): DrizzleAdapter<SessionAttributesOf<T>, UserAttributesOf<U>> {
		return new DrizzleAdapter({ dialect: "postgres", ...config } as DrizzleAdapterConfig) as DrizzleAdapter<
			SessionAttributesOf<T>,
			UserAttributesOf<U>
		>;
	}

	/**
	 * Creates a MySQL adapter. The session and user attribute types are
	 * inferred from your table definitions.
	 *
	 * ### Example
	 *
	 * ```ts
	 * import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";
	 * import { db } from "./db";
	 * import { sessions, users } from "./db/schema";
	 *
	 * const adapter = DrizzleAdapter.mysql({ db, tables: { sessions, users } });
	 * ```
	 *
	 * @param config - The database instance and session/user tables.
	 * @typeParam T - The session table type.
	 * @typeParam U - The user table type.
	 * @returns A `DrizzleAdapter` typed to the tables' attributes.
	 */
	static mysql<T extends MySQLSessionTable, U extends MySQLUserTable>(config: {
		db: MySqlAsyncDatabase<any, any>;
		tables: { sessions: T; users: U };
	}): DrizzleAdapter<SessionAttributesOf<T>, UserAttributesOf<U>> {
		return new DrizzleAdapter({ dialect: "mysql", ...config } as DrizzleAdapterConfig) as DrizzleAdapter<SessionAttributesOf<T>, UserAttributesOf<U>>;
	}

	insertSession(session: DatabaseSession<S["insert"]>): Promise<DatabaseSession<S["select"]>> {
		return this.driver.insertSession(session);
	}

	updateSessionById(userId: string, sessionId: string, session: SessionUpdate<S>): Promise<boolean> {
		return this.driver.updateSessionById(userId, sessionId, session);
	}

	deleteSessionById(userId: string, sessionId: string): Promise<boolean> {
		return this.driver.deleteSessionById(userId, sessionId);
	}

	deleteSessionsByUserId(userId: string): Promise<boolean> {
		return this.driver.deleteSessionsByUserId(userId);
	}

	deleteExpiredSessions(olderThan: Date): Promise<number> {
		return this.driver.deleteExpiredSessions(olderThan);
	}

	findSessionsByUserId(userId: string): Promise<DatabaseSession<S["select"]>[]> {
		return this.driver.findSessionsByUserId(userId);
	}

	insertUser(user: DatabaseUser<U["insert"]>): Promise<DatabaseUser<U["select"]>> {
		return this.driver.insertUser(user);
	}

	findUserById(userId: string): Promise<DatabaseUser<U["select"]> | null> {
		return this.driver.findUserById(userId);
	}

	findUserByUniqueAttribute(key: UserUniqueKey<U>, value: unknown): Promise<DatabaseUser<U["select"]> | null> {
		return this.driver.findUserByUniqueAttribute(key, value);
	}

	updateUserById(userId: string, user: UserUpdate<U>): Promise<void> {
		return this.driver.updateUserById(userId, user);
	}

	deleteUserById(userId: string): Promise<void> {
		return this.driver.deleteUserById(userId);
	}

	findSessionWithUserById(sessionId: string): Promise<{ session: DatabaseSession<S["select"]>; user: DatabaseUser<U["select"]> } | null> {
		return this.driver.findSessionWithUserById(sessionId);
	}
}
