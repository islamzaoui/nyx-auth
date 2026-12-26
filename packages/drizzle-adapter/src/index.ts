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
 * bun add @nyx-auth/core @nyx-auth/drizzle-adapter drizzle-orm@1.0.0-rc.4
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
import { getTableName, getTableUniqueName } from "drizzle-orm";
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
	 * @throws {Error} If both are the same table.
	 */
	sqlite<S extends SQLiteSessionTable, U extends SQLiteUserTable>(config: {
		db: SQLiteAsyncDatabase<any, any, any>;
		tables: { sessions: S; users: U };
	}): TablesAdapter<S, U> {
		assertDistinctTables(config.tables);
		return createSQLiteAdapter(config.db, config.tables.sessions, config.tables.users);
	},

	/**
	 * Creates a PostgreSQL adapter.
	 *
	 * @param config - The database instance and session/user tables.
	 * @returns An adapter typed to the tables' attributes.
	 * @throws {Error} If both are the same table.
	 */
	postgres<S extends PgSessionTable, U extends PgUserTable>(config: {
		db: PgAsyncDatabase<any, any>;
		tables: { sessions: S; users: U };
	}): TablesAdapter<S, U> {
		assertDistinctTables(config.tables);
		return createPostgresAdapter(config.db, config.tables.sessions, config.tables.users);
	},

	/**
	 * Creates a MySQL adapter.
	 *
	 * @param config - The database instance and session/user tables.
	 * @returns An adapter typed to the tables' attributes.
	 * @throws {Error} If both are the same table.
	 */
	mysql<S extends MySQLSessionTable, U extends MySQLUserTable>(config: {
		db: MySqlAsyncDatabase<any, any>;
		tables: { sessions: S; users: U };
	}): TablesAdapter<S, U> {
		assertDistinctTables(config.tables);
		return createMySQLAdapter(config.db, config.tables.sessions, config.tables.users);
	},
};

// Compared with their schemas, since same-named tables in different schemas can be joined.
function assertDistinctTables(tables: { sessions: Table; users: Table }): void {
	if (getTableUniqueName(tables.sessions) === getTableUniqueName(tables.users)) {
		throw new Error(`DrizzleAdapter: sessions and users must be different tables, both are "${getTableName(tables.sessions)}"`);
	}
}
