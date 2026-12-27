/**
 * @packageDocumentation
 *
 * Drizzle ORM PostgreSQL adapter for {@link "@nyx-auth/core"!Nyx}.
 *
 * ### Installation
 *
 * ```sh
 * bun add @nyx-auth/core @nyx-auth/adapter-drizzle drizzle-orm@1.0.0-rc.6
 * ```
 */
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";
import type { PgPluginTable, PgSessionTable, PgUserTable } from "./drivers/postgresql";
import { createPostgresDriver } from "./drivers/postgresql";
import { createAdapter } from "./utils/adapter";
import type { TablesAdapter } from "./utils/tables";
import { assertDistinctTables } from "./utils/tables";

export type { PgPluginTable, PgSessionTable, PgUserTable };

/**
 * Creates a PostgreSQL adapter.
 *
 * The session and user attribute types are inferred from your table
 * definitions, so no explicit generics are needed.
 *
 * ### Example
 *
 * ```ts
 * import { Nyx } from "@nyx-auth/core";
 * import { postgresAdapter } from "@nyx-auth/adapter-drizzle/postgres";
 * import { db } from "./db";
 * import { sessions, users } from "./db/schema";
 *
 * export const nyx = new Nyx({
 * 	adapter: postgresAdapter({ db, tables: { sessions, users } }),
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
export function postgresAdapter<Tables extends { sessions: PgSessionTable; users: PgUserTable } & Record<string, PgPluginTable>>(config: {
	db: PgAsyncDatabase<any, any>;
	tables: Tables;
}): TablesAdapter<Tables> {
	assertDistinctTables(config.tables);
	return createAdapter(createPostgresDriver(config.db), config.tables);
}
