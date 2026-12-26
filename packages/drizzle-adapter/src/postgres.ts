/**
 * @packageDocumentation
 *
 * Drizzle ORM PostgreSQL adapter for {@link "@nyx-auth/core"!Nyx}.
 *
 * ### Installation
 *
 * ```sh
 * bun add @nyx-auth/core @nyx-auth/drizzle-adapter drizzle-orm@1.0.0-rc.6
 * ```
 */
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";
import type { PgSessionTable, PgUserTable } from "./drivers/postgresql";
import { createPostgresAdapter } from "./drivers/postgresql";
import type { TablesAdapter } from "./utils/tables";
import { assertDistinctTables } from "./utils/tables";

export type { PgSessionTable, PgUserTable };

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
 * import { postgresAdapter } from "@nyx-auth/drizzle-adapter/postgres";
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
 * @param config - The database instance and session/user tables.
 * @returns An adapter typed to the tables' attributes.
 * @throws {Error} If both are the same table.
 */
export function postgresAdapter<S extends PgSessionTable, U extends PgUserTable>(config: {
	db: PgAsyncDatabase<any, any>;
	tables: { sessions: S; users: U };
}): TablesAdapter<S, U> {
	assertDistinctTables(config.tables);
	return createPostgresAdapter(config.db, config.tables.sessions, config.tables.users);
}
