/**
 * @packageDocumentation
 *
 * Drizzle ORM SQLite adapter for {@link "@nyx-auth/core"!Nyx}.
 *
 * ### Installation
 *
 * ```sh
 * bun add @nyx-auth/core @nyx-auth/adapter-drizzle drizzle-orm@1.0.0-rc.6
 * ```
 */
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import type { SQLitePluginTable, SQLiteSessionTable, SQLiteUserTable } from "./drivers/sqlite";
import { createSQLiteDriver } from "./drivers/sqlite";
import { createAdapter } from "./utils/adapter";
import type { TablesAdapter } from "./utils/tables";
import { assertDistinctTables } from "./utils/tables";

export type { SQLitePluginTable, SQLiteSessionTable, SQLiteUserTable };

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
 * import { sqliteAdapter } from "@nyx-auth/adapter-drizzle/sqlite";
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
 * @param config - The database instance and the tables: `sessions`, `users`, and
 * any others your plugins need, under names of your choice.
 * @returns An adapter typed to the tables' attributes.
 * @throws {Error} If two of them are the same table.
 */
export function sqliteAdapter<Tables extends { sessions: SQLiteSessionTable; users: SQLiteUserTable } & Record<string, SQLitePluginTable>>(config: {
	db: SQLiteAsyncDatabase<any, any, any>;
	tables: Tables;
}): TablesAdapter<Tables> {
	assertDistinctTables(config.tables);
	return createAdapter(createSQLiteDriver(config.db), config.tables);
}
