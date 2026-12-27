import type { SessionColumns, UserColumns } from "@nyx-auth/core";
import type { ColumnBaseConfig, Table } from "drizzle-orm";
import { count, sql } from "drizzle-orm";
import type { PgAsyncDatabase, PgColumn, PgTable, PgTableWithColumns } from "drizzle-orm/pg-core";
import { alias, getTableConfig } from "drizzle-orm/pg-core";
import { type Driver, supportsTransactions } from "../utils/adapter";
import type { Queries, Row, SelectOptions } from "../utils/statements";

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

/** Returned for each row that was changed, to count them without reading them. */
const MATCHED = { matched: sql<number>`1` };

/**
 * What Drizzle uses for queries that aren't prepared. It names the others, and named
 * statements stay on the connection, which breaks poolers such as PgBouncer.
 */
const UNNAMED = false as never;

function createQueries(db: PgAsyncDatabase<any, any>): Queries {
	const select = (table: Table, { fields, joins, where, orderBy, limit, offset }: SelectOptions) => {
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
	};

	// Drizzle can't type the rows of a table it only knows at runtime
	return {
		select(table, options) {
			const query = select(table, options).prepare(UNNAMED);
			return (values) => query.execute(values);
		},
		count(table, where) {
			const query = db
				.select({ count: count() })
				.from(table as PgTable)
				.where(where)
				.prepare(UNNAMED);
			return async (values) => (await query.execute(values))[0]?.count ?? 0;
		},
		insert(table, row) {
			const query = db
				.insert(table as PgTable)
				.values(row)
				.returning()
				.prepare(UNNAMED);
			return async (values) => ((await query.execute(values)) as Row[])[0];
		},
		insertMany: (table, rows) => () => db.insert(table as PgTable).values(rows),
		update(table, where, values) {
			const query = db
				.update(table as PgTable)
				.set(values)
				.where(where)
				.returning(MATCHED)
				.prepare(UNNAMED);
			return async (values) => (await query.execute(values)).length;
		},
		delete(table, where) {
			const query = db
				.delete(table as PgTable)
				.where(where)
				.returning(MATCHED)
				.prepare(UNNAMED);
			return async (values) => (await query.execute(values)).length;
		},
	};
}

export function createPostgresDriver(db: PgAsyncDatabase<any, any>): Driver {
	return {
		dialect: "postgres",
		config: (table) => getTableConfig(table as PgTable),
		alias: (table, name) => alias(table as PgTable, name),
		queries: createQueries(db),
		...(supportsTransactions(db) && { transaction: (run) => db.transaction((tx) => run({ queries: createQueries(tx) })) }),
		bindsInserts: true,
		maxParameters: 30_000,
	};
}
