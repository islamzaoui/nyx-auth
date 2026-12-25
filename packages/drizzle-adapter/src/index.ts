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
import type { Adapter, Attributes } from "@nyx-auth/core";
import type { Table } from "drizzle-orm";
import { getTableName } from "drizzle-orm";
import type { MySqlAsyncDatabase } from "drizzle-orm/mysql-core";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import type { MySQLSessionTable, MySQLUserTable } from "./drivers/mysql";
import { createMySQLAdapter } from "./drivers/mysql";
import type { PgSessionTable, PgUserTable } from "./drivers/postgresql";
import { createPostgresAdapter } from "./drivers/postgresql";
import type { SessionColumns, UserColumns } from "./drivers/rows";
import type { SQLiteSessionTable, SQLiteUserTable } from "./drivers/sqlite";
import { createSQLiteAdapter } from "./drivers/sqlite";

export type { MySQLSessionTable, MySQLUserTable, PgSessionTable, PgUserTable, SQLiteSessionTable, SQLiteUserTable };

type InferableTable = { $inferSelect: object; $inferInsert: object };

/** The attributes of a table: every column except the base ones managed by nyx-auth. */
type TableAttributes<T extends InferableTable, BaseColumns> = Attributes<
	{ [K in keyof T["$inferSelect"] as Exclude<K, keyof BaseColumns>]: T["$inferSelect"][K] },
	{ [K in keyof T["$inferInsert"] as Exclude<K, keyof BaseColumns>]: T["$inferInsert"][K] }
>;

/** The {@link Adapter} for a pair of tables, typed to their attributes. */
type TablesAdapter<S extends InferableTable, U extends InferableTable> = Adapter<TableAttributes<S, SessionColumns>, TableAttributes<U, UserColumns>>;

/**
 * Drizzle ORM adapters for nyx-auth, one factory per dialect.
 *
 * The session and user attribute types are inferred from your table
 * definitions, so no explicit generics are needed.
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
 */
export const DrizzleAdapter = {
	/**
	 * Creates a SQLite adapter.
	 *
	 * @param config - The database instance and session/user tables.
	 * @returns An adapter typed to the tables' attributes.
	 * @throws {Error} If both tables have the same name.
	 */
	sqlite<S extends SQLiteSessionTable, U extends SQLiteUserTable>(config: {
		db: SQLiteAsyncDatabase<any, any, any>;
		tables: { sessions: S; users: U };
	}): TablesAdapter<S, U> {
		assertDistinctNames(config.tables);
		return createSQLiteAdapter(config.db, config.tables.sessions, config.tables.users);
	},

	/**
	 * Creates a PostgreSQL adapter.
	 *
	 * @param config - The database instance and session/user tables.
	 * @returns An adapter typed to the tables' attributes.
	 * @throws {Error} If both tables have the same name.
	 */
	postgres<S extends PgSessionTable, U extends PgUserTable>(config: {
		db: PgAsyncDatabase<any, any>;
		tables: { sessions: S; users: U };
	}): TablesAdapter<S, U> {
		assertDistinctNames(config.tables);
		return createPostgresAdapter(config.db, config.tables.sessions, config.tables.users);
	},

	/**
	 * Creates a MySQL adapter.
	 *
	 * @param config - The database instance and session/user tables.
	 * @returns An adapter typed to the tables' attributes.
	 * @throws {Error} If both tables have the same name.
	 */
	mysql<S extends MySQLSessionTable, U extends MySQLUserTable>(config: {
		db: MySqlAsyncDatabase<any, any>;
		tables: { sessions: S; users: U };
	}): TablesAdapter<S, U> {
		assertDistinctNames(config.tables);
		return createMySQLAdapter(config.db, config.tables.sessions, config.tables.users);
	},
};

// The tables are joined in a single query, where same-named tables (e.g. in
// different schemas) would make the column references ambiguous.
function assertDistinctNames(tables: { sessions: Table; users: Table }): void {
	const name = getTableName(tables.sessions);
	if (name === getTableName(tables.users)) {
		throw new Error(`DrizzleAdapter: sessions and users tables must have distinct names, both are named "${name}"`);
	}
}
