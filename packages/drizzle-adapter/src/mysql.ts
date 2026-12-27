/**
 * @packageDocumentation
 *
 * Drizzle ORM MySQL adapter for {@link "@nyx-auth/core"!Nyx}.
 *
 * ### Installation
 *
 * ```sh
 * bun add @nyx-auth/core @nyx-auth/drizzle-adapter drizzle-orm@1.0.0-rc.6
 * ```
 */
import type { MySqlAsyncDatabase } from "drizzle-orm/mysql-core";
import type { MySQLPluginTable, MySQLSessionTable, MySQLUserTable } from "./drivers/mysql";
import { createMySQLDriver } from "./drivers/mysql";
import { createAdapter } from "./utils/adapter";
import type { TablesAdapter } from "./utils/tables";
import { assertDistinctTables } from "./utils/tables";

export type { MySQLPluginTable, MySQLSessionTable, MySQLUserTable };

/**
 * Creates an MySQL adapter.
 *
 * The session and user attribute types are inferred from your table
 * definitions, so no explicit generics are needed.
 *
 * ### Example
 *
 * ```ts
 * import { Nyx } from "@nyx-auth/core";
 * import { mysqlAdapter } from "@nyx-auth/drizzle-adapter/mysql";
 * import { db } from "./db";
 * import { sessions, users } from "./db/schema";
 *
 * export const nyx = new Nyx({
 * 	adapter: mysqlAdapter({ db, tables: { sessions, users } }),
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
export function mysqlAdapter<Tables extends { sessions: MySQLSessionTable; users: MySQLUserTable } & Record<string, MySQLPluginTable>>(config: {
	db: MySqlAsyncDatabase<any, any>;
	tables: Tables;
}): TablesAdapter<Tables> {
	assertDistinctTables(config.tables);
	return createAdapter(createMySQLDriver(config.db), config.tables);
}
