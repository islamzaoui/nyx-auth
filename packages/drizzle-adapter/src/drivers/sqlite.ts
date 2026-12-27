import type { SessionColumns, UserColumns } from "@nyx-auth/core";
import type { ColumnBaseConfig, Table } from "drizzle-orm";
import { count, Placeholder, sql } from "drizzle-orm";
import type { SQLiteAsyncDatabase, SQLiteColumn, SQLiteTable, SQLiteTableWithColumns } from "drizzle-orm/sqlite-core";
import { alias, getTableConfig } from "drizzle-orm/sqlite-core";
import { type Driver, sessionKind, supportsTransactions } from "../utils/adapter";
import { type ReplayDriver, runReplayed } from "../utils/replay";
import type { Queries, Returned, Row, SelectOptions, Statement } from "../utils/statements";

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

/**
 * Whether the driver returns the number of rows a statement matched, without those
 * of triggers and cascades. That takes half as long as returning something for each row.
 */
function reportsMatches(db: SQLiteAsyncDatabase<any, any, any>): boolean {
	if (sessionKind(db) === "BetterSQLiteSession") return true;
	if (sessionKind(db) !== "SQLiteBunSession") return false;
	// Older versions of Bun include triggers and cascades
	const { versions }: { versions?: { bun?: string } } = Reflect.get(globalThis, "process") ?? {};
	const [major = 0, minor = 0] = (versions?.bun ?? "").split(".").map(Number);
	return major > 1 || (major === 1 && minor >= 5);
}

/** Returned for each row that was changed, to count them without reading them. */
const MATCHED = { matched: sql<number>`1` };

/** An update or a delete whose rows are to be counted. */
interface Countable {
	prepare(): { run(values: Row): Returned<{ changes: number | bigint }> };
	returning(fields: typeof MATCHED): { prepare(): { all(values: Row): Returned<unknown[]> } };
}

function createQueries(db: SQLiteAsyncDatabase<any, any, any>): Queries {
	const countsMatches = reportsMatches(db);
	const select = (table: Table, { fields, joins, where, orderBy, limit, offset }: SelectOptions) => {
		let query = db
			.select(fields as Record<string, SQLiteColumn>)
			.from(table as SQLiteTable)
			.where(where)
			.orderBy(...orderBy)
			.$dynamic();
		for (const join of joins) query = query.leftJoin(join.table as SQLiteTable, join.on);
		if (limit !== undefined) query = query.limit(limit);
		if (offset !== undefined) query = query.offset(offset);
		return query;
	};

	const countRows = (query: Countable): Statement<number> => {
		if (countsMatches) {
			const change = query.prepare();
			return (values) => map(change.run(values), ({ changes }) => Number(changes));
		}
		const change = query.returning(MATCHED).prepare();
		return (values) => map(change.all(values), (rows) => rows.length);
	};

	// Drizzle can't type the rows of a table it only knows at runtime, nor the drivers that are synchronous
	return {
		select(table, options) {
			const query = select(table, options).prepare();
			return (values) => query.all(values);
		},
		count(table, where) {
			const query = db
				.select({ count: count() })
				.from(table as SQLiteTable)
				.where(where)
				.prepare();
			return (values) => map(query.get(values), (row) => row?.count ?? 0);
		},
		insert(table, row) {
			const query = db
				.insert(table as SQLiteTable)
				.values(row)
				.returning()
				.prepare();
			return (values) => map(query.all(values), (rows) => rows[0] as Row | undefined);
		},
		insertMany(table, rows) {
			const query = db.insert(table as SQLiteTable).values(rows);
			// Only used to repeat them, see `runReplayed`
			return () => (isSync(db) ? query.returning().all() : query.run());
		},
		update(table, where, values) {
			const query = db
				.update(table as SQLiteTable)
				.set(values)
				.where(where);
			return countRows(query);
		},
		delete(table, where) {
			const query = db.delete(table as SQLiteTable).where(where);
			return countRows(query);
		},
	};
}

function isSync(db: SQLiteAsyncDatabase<any, any, any>): boolean {
	return Reflect.get(db, "resultKind") === "sync";
}

/** Runs synchronous callbacks in a transaction. */
function createTransact(db: SQLiteAsyncDatabase<any, any, any>): ReplayDriver["transact"] {
	// Both create a function that runs in a transaction. Drizzle creates another each time, which takes longer than to run it
	if (["SQLiteBunSession", "BetterSQLiteSession"].includes(sessionKind(db))) {
		const client: { transaction(run: (callback: () => void) => void): (callback: () => void) => void } = Reflect.get(db, "$client");
		if (client) return client.transaction((callback) => callback());
	}
	return (run) => void db.transaction((): any => run());
}

/** Only for synchronous drivers, whose transactions use the same connection as the queries outside of them. */
function createReplayDriver(db: SQLiteAsyncDatabase<any, any, any>, maxParameters: number): ReplayDriver {
	const inserts = new Map<Table, Statement<unknown>>();

	const build = (table: Table, rows: Row[]) => {
		const query = db
			.insert(table as SQLiteTable)
			.values(rows)
			.prepare();
		return (values?: Row) => query.run(values);
	};

	return {
		transact: createTransact(db),
		insertStored(table, rows) {
			const [row] = rows;
			if (!row || rows.length > 1) return build(table, rows);
			// Most often a single row, with a value for each of the columns
			let insert = inserts.get(table);
			if (!insert) {
				insert = build(table, [Object.fromEntries(Object.keys(row).map((name) => [name, new Placeholder(name)]))]);
				inserts.set(table, insert);
			}
			const execute = insert;
			return () => void execute(row);
		},
		maxParameters,
	};
}

/**
 * The parameters allowed in a statement, for the drivers known to differ from the
 * limit of older versions of SQLite. Cloudflare allows fewer, and Bun and
 * better-sqlite3 come with a recent version.
 */
const MAX_PARAMETERS: Record<string, number> = { SQLiteD1Session: 100, SQLiteDOSession: 100, SQLiteBunSession: 30_000, BetterSQLiteSession: 30_000 };

export function createSQLiteDriver(db: SQLiteAsyncDatabase<any, any, any>): Driver {
	const maxParameters = MAX_PARAMETERS[sessionKind(db)] ?? 999;
	const replayDriver = isSync(db) ? createReplayDriver(db, maxParameters) : undefined;
	return {
		dialect: "sqlite",
		config: (table) => getTableConfig(table as SQLiteTable),
		alias: (table, name) => alias(table as SQLiteTable, name),
		queries: createQueries(db),
		...(supportsTransactions(db) && {
			transaction: async (run) => {
				if (replayDriver) return runReplayed(replayDriver, (replay) => run({ replay }));
				return db.transaction((tx) => run({ queries: createQueries(tx) }));
			},
		}),
		bindsInserts: true,
		maxParameters,
	};
}
