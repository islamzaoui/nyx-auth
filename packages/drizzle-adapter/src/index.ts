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
 * `DrizzleAdapter.sqlite`, `.postgres` and `.mysql` return a plain
 * {@link "@nyx-auth/core"!Adapter}, so there is no adapter class to construct.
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
import type { Adapter } from "@nyx-auth/core";
import type { MySqlAsyncDatabase } from "drizzle-orm/mysql-core";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import { createMySQLAdapter, type MySQLSessionTable, type MySQLUserTable } from "./drivers/mysql";
import { createPostgresAdapter, type PgSessionTable, type PgUserTable } from "./drivers/postgresql";
import { assertTables } from "./drivers/shared";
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

type SessionAttributesOf<T extends SQLiteSessionTable | PgSessionTable | MySQLSessionTable> = InferAttributes<T, SessionBaseColumn> & {
	unique: string;
};

/** The attribute names of a user table that can be declared unique: every column but the primary `id`. */
type UserAttributeKey<T extends { $inferSelect: object }> = Exclude<keyof T["$inferSelect"] & string, UserBaseColumn>;

type UserAttributesOf<T extends SQLiteUserTable | PgUserTable | MySQLUserTable, Unique extends string> = InferAttributes<T, UserBaseColumn> & {
	unique: Unique;
};

/**
 * Drizzle ORM adapters for nyx-auth. Pick the factory matching your
 * database; each infers the session and user attribute types from your table
 * definitions and returns an {@link Adapter} to pass to `new Nyx({ adapter })`.
 *
 * Which user attributes are unique is inferred from your table definition at
 * runtime (`.unique()`, single-column unique indexes and constraints), and
 * `nyx.user.getBy` rejects any other key with `INVALID_UNIQUE_KEY`. Drizzle's
 * column types do not record uniqueness, so the compiler cannot know it. To
 * make `getBy` reject other keys at compile time too, pass `uniqueKeys` (for
 * example `["email", "username"]`): only those keys are then accepted, and each
 * is checked against the table definition, throwing if it is not a unique,
 * non-primary column.
 *
 * Every factory throws an {@link "@nyx-auth/core"!AdapterError} with code
 * `INVALID_OPTIONS` if both tables have the same name, if `secretHash` is not
 * a binary column, or if `createdAt` / `lastVerifiedAt` do not map to a `Date`.
 */
export const DrizzleAdapter = {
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
	 * @param config - The database instance, the session/user tables and the unique user attributes.
	 * @typeParam T - The session table type.
	 * @typeParam U - The user table type.
	 * @typeParam K - The unique user attribute names, inferred from `uniqueKeys` (every attribute when omitted).
	 * @returns An {@link Adapter} typed to the tables' attributes.
	 */
	sqlite<T extends SQLiteSessionTable, U extends SQLiteUserTable, const K extends UserAttributeKey<U> = UserAttributeKey<U>>(config: {
		db: SQLiteAsyncDatabase<any, any, any>;
		tables: { sessions: T; users: U };
		uniqueKeys?: readonly K[];
	}): Adapter<SessionAttributesOf<T>, UserAttributesOf<U, K>> {
		assertTables(config.tables.sessions, config.tables.users);
		return createSQLiteAdapter<SessionAttributesOf<T>, UserAttributesOf<U, K>>(
			config.db,
			config.tables.sessions,
			config.tables.users,
			config.uniqueKeys
		);
	},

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
	 * @param config - The database instance, the session/user tables and the unique user attributes.
	 * @typeParam T - The session table type.
	 * @typeParam U - The user table type.
	 * @typeParam K - The unique user attribute names, inferred from `uniqueKeys` (every attribute when omitted).
	 * @returns An {@link Adapter} typed to the tables' attributes.
	 */
	postgres<T extends PgSessionTable, U extends PgUserTable, const K extends UserAttributeKey<U> = UserAttributeKey<U>>(config: {
		db: PgAsyncDatabase<any, any>;
		tables: { sessions: T; users: U };
		uniqueKeys?: readonly K[];
	}): Adapter<SessionAttributesOf<T>, UserAttributesOf<U, K>> {
		assertTables(config.tables.sessions, config.tables.users);
		return createPostgresAdapter<SessionAttributesOf<T>, UserAttributesOf<U, K>>(
			config.db,
			config.tables.sessions,
			config.tables.users,
			config.uniqueKeys
		);
	},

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
	 * @param config - The database instance, the session/user tables and the unique user attributes.
	 * @typeParam T - The session table type.
	 * @typeParam U - The user table type.
	 * @typeParam K - The unique user attribute names, inferred from `uniqueKeys` (every attribute when omitted).
	 * @returns An {@link Adapter} typed to the tables' attributes.
	 */
	mysql<T extends MySQLSessionTable, U extends MySQLUserTable, const K extends UserAttributeKey<U> = UserAttributeKey<U>>(config: {
		db: MySqlAsyncDatabase<any, any>;
		tables: { sessions: T; users: U };
		uniqueKeys?: readonly K[];
	}): Adapter<SessionAttributesOf<T>, UserAttributesOf<U, K>> {
		assertTables(config.tables.sessions, config.tables.users);
		return createMySQLAdapter<SessionAttributesOf<T>, UserAttributesOf<U, K>>(
			config.db,
			config.tables.sessions,
			config.tables.users,
			config.uniqueKeys
		);
	},
} as const;
