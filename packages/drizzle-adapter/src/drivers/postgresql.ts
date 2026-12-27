import type { SessionColumns, UserColumns } from "@nyx-auth/core";
import type { ColumnBaseConfig } from "drizzle-orm";
import { count } from "drizzle-orm";
import type { PgAsyncDatabase, PgColumn, PgTable, PgTableWithColumns } from "drizzle-orm/pg-core";
import { alias, getTableConfig } from "drizzle-orm/pg-core";
import { type Driver, type Queries, type Row, supportsTransactions } from "../utils/adapter";

/** A `NOT NULL` column holding `Data`. */
type RequiredColumn<Data> = PgColumn<any, ColumnBaseConfig<any> & { data: Data; notNull: true }, any>;

/**
 * A PostgreSQL session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 */
export type PgSessionTable = PgTableWithColumns<{
	dialect: "pg";
	isAlias: boolean;
	columns: { [Key in keyof SessionColumns]: RequiredColumn<SessionColumns[Key]> };
	schema: any;
	name: any;
}>;

/**
 * A PostgreSQL user table definition.
 *
 * Requires a base `id` column; any additional columns are treated as user
 * attributes.
 */
export type PgUserTable = PgTableWithColumns<{
	dialect: "pg";
	isAlias: boolean;
	columns: { [Key in keyof UserColumns]: RequiredColumn<UserColumns[Key]> };
	schema: any;
	name: any;
}>;

/** Any other PostgreSQL table, for the plugins that need one. */
export type PgPluginTable = PgTable<{
	dialect: "pg";
	isAlias: boolean;
	columns: Record<string, PgColumn<any, any, any>>;
	schema: any;
	name: any;
}>;

function createQueries(db: PgAsyncDatabase<any, any>): Queries {
	return {
		select: (table, { fields, joins, where, orderBy, limit, offset }) => {
			let query = db
				.select(fields as Record<string, PgColumn>)
				.from(table as PgTable)
				.where(where)
				.orderBy(...orderBy)
				.$dynamic();
			for (const join of joins) query = query.leftJoin(join.table as PgTable, join.on);
			if (limit !== undefined) query = query.limit(limit);
			if (offset !== undefined) query = query.offset(offset);
			return query;
		},
		count: async (table, where) => {
			const [row] = await db
				.select({ count: count() })
				.from(table as PgTable)
				.where(where);
			return row?.count ?? 0;
		},
		insert: async (table, row) => {
			// Drizzle can't type the rows of a table it only knows at runtime
			const [inserted] = (await db
				.insert(table as PgTable)
				.values(row)
				.returning()) as Row[];
			return inserted;
		},
		insertMany: (table, rows) => db.insert(table as PgTable).values(rows),
		update: async (table, where, values) =>
			(
				await db
					.update(table as PgTable)
					.set(values)
					.where(where)
					.returning()
			).length,
		delete: async (table, where) =>
			(
				await db
					.delete(table as PgTable)
					.where(where)
					.returning()
			).length,
	};
}

export function createPostgresDriver(db: PgAsyncDatabase<any, any>): Driver {
	return {
		dialect: "postgres",
		config: (table) => getTableConfig(table as PgTable),
		alias: (table, name) => alias(table as PgTable, name),
		queries: createQueries(db),
		...(supportsTransactions(db) && { transaction: (run) => db.transaction((tx) => run(createQueries(tx))) }),
		maxParameters: 30_000,
	};
}
