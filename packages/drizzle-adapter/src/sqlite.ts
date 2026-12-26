/**
 * @packageDocumentation
 *
 * Drizzle ORM SQLite adapter for {@link "@nyx-auth/core"!Nyx}.
 *
 * ### Installation
 *
 * ```sh
 * bun add @nyx-auth/core @nyx-auth/drizzle-adapter drizzle-orm@1.0.0-rc.6
 * ```
 */
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import type { SQLiteSessionTable, SQLiteUserTable } from "./drivers/sqlite";
import { createSQLiteAdapter } from "./drivers/sqlite";
import type { TablesAdapter } from "./utils/tables";
import { assertDistinctTables } from "./utils/tables";

export type { SQLiteSessionTable, SQLiteUserTable };

/**
 * Creates a SQLite adapter.
 *
 * The session and user attribute types are inferred from your table
 * definitions, so no explicit generics are needed.
 *
 * ### Example
 *
 * ```ts
 * import { Nyx } from "@nyx-auth/core";
 * import { sqliteAdapter } from "@nyx-auth/drizzle-adapter/sqlite";
 * import { db } from "./db";
 * import { sessions, users } from "./db/schema";
 *
 * export const nyx = new Nyx({
 * 	adapter: sqliteAdapter({ db, tables: { sessions, users } }),
 * 	session: {
 * 		mapSessionAttributes: (attributes) => ({
 * 			ipAddress: attributes.ipAddress,
 * 		}),
 * 	},
 * 	user: {
 * 		mapUserAttributes: (attributes) => ({
 * 			email: attributes.email,
 * 		}),
 * 	},
 * });
 * ```
 *
 * @param config - The database instance and session/user tables.
 * @returns An adapter typed to the tables' attributes.
 * @throws {Error} If both are the same table.
 */
export function sqliteAdapter<S extends SQLiteSessionTable, U extends SQLiteUserTable>(config: {
	db: SQLiteAsyncDatabase<any, any, any>;
	tables: { sessions: S; users: U };
}): TablesAdapter<S, U> {
	assertDistinctTables(config.tables);
	return createSQLiteAdapter(config.db, config.tables.sessions, config.tables.users);
}
