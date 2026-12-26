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
import type { MySQLSessionTable, MySQLUserTable } from "./drivers/mysql";
import { createMySQLAdapter } from "./drivers/mysql";
import type { TablesAdapter } from "./utils/tables";
import { assertDistinctTables } from "./utils/tables";

export type { MySQLSessionTable, MySQLUserTable };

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
 * @param config - The database instance and session/user tables.
 * @returns An adapter typed to the tables' attributes.
 * @throws {Error} If both are the same table.
 */
export function mysqlAdapter<S extends MySQLSessionTable, U extends MySQLUserTable>(config: {
	db: MySqlAsyncDatabase<any, any>;
	tables: { sessions: S; users: U };
}): TablesAdapter<S, U> {
	assertDistinctTables(config.tables);
	return createMySQLAdapter(config.db, config.tables.sessions, config.tables.users);
}
