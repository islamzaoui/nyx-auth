import type { SessionColumns, UserColumns } from "@nyx-auth/core";
import type { ColumnBaseConfig } from "drizzle-orm";
import { count } from "drizzle-orm";
import type { SQLiteAsyncDatabase, SQLiteColumn, SQLiteTable, SQLiteTableWithColumns } from "drizzle-orm/sqlite-core";
import { alias, getTableConfig } from "drizzle-orm/sqlite-core";
import { type Driver, type Queries, type Returned, type Row, sessionKind, supportsTransactions } from "../utils/adapter";
import { runReplayed } from "../utils/replay";

/** A `NOT NULL` column holding `Data`. */
type RequiredColumn<Data> = SQLiteColumn<ColumnBaseConfig<any> & { data: Data; notNull: true }>;

/**
 * A SQLite session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 */
export type SQLiteSessionTable = SQLiteTableWithColumns<{
	dialect: "sqlite";
	isAlias: boolean;
	columns: { [Key in keyof SessionColumns]: RequiredColumn<SessionColumns[Key]> };
	schema: any;
	name: any;
}>;

/**
 * A SQLite user table definition.
 *
 * Requires a base `id` column; any additional columns are treated as user
 * attributes.
 */
export type SQLiteUserTable = SQLiteTableWithColumns<{
	dialect: "sqlite";
	isAlias: boolean;
	columns: { [Key in keyof UserColumns]: RequiredColumn<UserColumns[Key]> };
	schema: any;
	name: any;
}>;

/** Any other SQLite table, for the plugins that need one. */
export type SQLitePluginTable = SQLiteTable<{
	dialect: "sqlite";
	isAlias: boolean;
	columns: Record<string, SQLiteColumn<any>>;
	schema: any;
	name: any;
}>;

/** Applies a function to the result of a query, right away if the driver is synchronous. */
function map<Input, Output>(result: Returned<Input>, transform: (result: Input) => Output): Returned<Output> {
	return typeof result === "object" && result !== null && "then" in result ? result.then(transform) : transform(result);
}

function createQueries(db: SQLiteAsyncDatabase<any, any, any>): Queries {
	return {
		select: (table, { fields, joins, where, orderBy, limit, offset }) => {
			let query = db
				.select(fields as Record<string, SQLiteColumn>)
				.from(table as SQLiteTable)
				.where(where)
				.orderBy(...orderBy)
				.$dynamic();
			for (const join of joins) query = query.leftJoin(join.table as SQLiteTable, join.on);
			if (limit !== undefined) query = query.limit(limit);
			if (offset !== undefined) query = query.offset(offset);
			return query.all();
		},
		count: (table, where) =>
			map(
				db
					.select({ count: count() })
					.from(table as SQLiteTable)
					.where(where)
					.get(),
				(row) => row?.count ?? 0
			),
		// Drizzle can't type the rows of a table it only knows at runtime
		insert: (table, row) =>
			map(
				db
					.insert(table as SQLiteTable)
					.values(row)
					.returning()
					.all(),
				(rows) => rows[0] as Row | undefined
			),
		insertMany: (table, rows) => {
			const query = db.insert(table as SQLiteTable).values(rows);
			// Only used to repeat them, see `runReplayed`
			return isSync(db) ? query.returning().all() : query.run();
		},
		update: (table, where, values) =>
			map(
				db
					.update(table as SQLiteTable)
					.set(values)
					.where(where)
					.returning()
					.all(),
				(rows) => rows.length
			),
		delete: (table, where) =>
			map(
				db
					.delete(table as SQLiteTable)
					.where(where)
					.returning()
					.all(),
				(rows) => rows.length
			),
	};
}

function isSync(db: SQLiteAsyncDatabase<any, any, any>): boolean {
	return Reflect.get(db, "resultKind") === "sync";
}

/** Runs a synchronous callback in a transaction, whose result Drizzle's types assume to be a promise. */
function transactSync<Result>(db: SQLiteAsyncDatabase<any, any, any>, run: (queries: Queries) => Result): Result {
	let result: { value: Result } | undefined;
	db.transaction((tx): any => {
		result = { value: run(createQueries(tx)) };
	});
	if (!result) throw new Error("The transaction was not run");
	return result.value;
}

/** Cloudflare allows fewer parameters than SQLite. */
const LIMITED_SESSIONS = new Set(["SQLiteD1Session", "SQLiteDOSession"]);

export function createSQLiteDriver(db: SQLiteAsyncDatabase<any, any, any>): Driver {
	const queries = createQueries(db);
	return {
		dialect: "sqlite",
		config: (table) => getTableConfig(table as SQLiteTable),
		alias: (table, name) => alias(table as SQLiteTable, name),
		queries,
		...(supportsTransactions(db) && {
			transaction: async (run) => {
				if (isSync(db)) return runReplayed(queries, (callback) => transactSync(db, callback), run);
				return db.transaction((tx) => run(createQueries(tx)));
			},
		}),
		maxParameters: LIMITED_SESSIONS.has(sessionKind(db)) ? 100 : 999,
	};
}
