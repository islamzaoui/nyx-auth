import type { Adapter, AdapterCondition, AdapterTable, AdapterTables, TableAttributes } from "@nyx-auth/core";
import { AdapterError } from "@nyx-auth/core";
import type { Column, SQL, Table } from "drizzle-orm";
import { and, asc, desc, entityKind, eq, getColumns, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, not, notInArray, or } from "drizzle-orm";
import { type Dialect, toAdapterError } from "./errors";
import { type UniqueConfig, uniqueKeys } from "./unique";

export type Row = Record<string, unknown>;

/** What a query returns: directly from the synchronous SQLite drivers, in a promise from the others. */
export type Returned<Result> = Result | PromiseLike<Result>;

export interface SelectOptions {
	/** The columns to return, or groups of them for each joined table. */
	fields: Record<string, Column | Record<string, Column>>;
	joins: { table: Table; on: SQL }[];
	where: SQL | undefined;
	orderBy: SQL[];
	limit: number | undefined;
	offset: number | undefined;
}

/** The queries each dialect writes in its own way, on a connection or a transaction. */
export interface Queries {
	select(table: Table, options: SelectOptions): Returned<Row[]>;
	count(table: Table, where: SQL | undefined): Returned<number>;
	/** Returns the stored row, if it could be read. */
	insert(table: Table, row: Row): Returned<Row | undefined>;
	/** Can return the stored rows. */
	insertMany(table: Table, rows: Row[]): Returned<unknown>;
	/** Returns the number of rows that matched. */
	update(table: Table, where: SQL, values: Row): Returned<number>;
	/** Returns the number of rows deleted. */
	delete(table: Table, where: SQL): Returned<number>;
}

export interface Driver {
	dialect: Dialect;
	/** The dialect's `getTableConfig`. */
	config(table: Table): UniqueConfig;
	/** The dialect's `alias`. */
	alias(table: Table, name: string): Table;
	queries: Queries;
	/** Left out if the driver has no transactions, for nyx-auth to undo the changes itself. */
	transaction?<Result>(run: (queries: Queries) => Promise<Result>): Promise<Result>;
	maxParameters: number;
}

/** Drivers that run each query in its own HTTP request, or in its own transaction. */
const WITHOUT_TRANSACTIONS = new Set(["SQLiteD1Session", "NeonHttpSession", "XataHttpSession", "PgRemoteSession", "MySqlRemoteSession"]);

export function supportsTransactions(db: object): boolean {
	return !WITHOUT_TRANSACTIONS.has(sessionKind(db));
}

/** The name Drizzle gives to the session of the database's driver. */
export function sessionKind(db: object): string {
	const session: unknown = Reflect.get(db, "session");
	if (typeof session !== "object" || session === null) return "";
	return String(Reflect.get(session.constructor, entityKind));
}

const MAX_ATTEMPTS = 20;

/** Waits longer and longer, for a random time so that conflicting transactions don't meet again. */
function backOff(attempt: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(2 ** attempt, 100)));
}

export function createAdapter<Tables extends TableAttributes>(driver: Driver, tables: Record<string, Table>): Adapter<Tables> {
	const createTables = (queries: Queries, onConflict?: (error: AdapterError) => void) => {
		const context = { driver, queries, tables, onConflict };
		// The rows are typed from the tables by the factories
		return Object.fromEntries(
			Object.entries(tables).map(([name, table]) => [name, createTable(context, name, table)])
		) as object as AdapterTables<Tables>;
	};

	async function transaction<Result>(
		begin: NonNullable<Driver["transaction"]>,
		run: (tables: AdapterTables<Tables>) => Promise<Result>
	): Promise<Result> {
		for (let attempt = 1; ; attempt++) {
			let conflict: AdapterError | undefined;
			let thrown: { error: unknown } | undefined;
			try {
				return await begin(async (queries) => {
					try {
						const result = await run(
							createTables(queries, (error) => {
								conflict ??= error;
							})
						);
						// Its changes are lost, even if `run` handled the error
						if (conflict) throw conflict;
						return result;
					} catch (error) {
						thrown = { error };
						throw error;
					}
				});
			} catch (cause) {
				const error = thrown ? thrown.error : wrapError(driver, "transaction", cause);
				if (!conflict && error instanceof AdapterError && error.code === "CONFLICT") conflict = error;
				if (!conflict) throw error;
				if (attempt === MAX_ATTEMPTS) throw conflict;
			}
			await backOff(attempt);
		}
	}

	const begin = driver.transaction;
	return {
		tables: createTables(driver.queries),
		maxParameters: driver.maxParameters,
		...(begin && { transaction: <Result>(run: (tables: AdapterTables<Tables>) => Promise<Result>) => transaction(begin, run) }),
	};
}

function wrapError(driver: Driver, operation: string, cause: unknown): AdapterError {
	return cause instanceof AdapterError ? cause : toAdapterError(driver.dialect, operation, cause);
}

interface TableContext {
	driver: Driver;
	queries: Queries;
	tables: Record<string, Table>;
	/** Set in a transaction, which has to be run again after a conflict. */
	onConflict: ((error: AdapterError) => void) | undefined;
}

function createTable({ driver, queries, tables, onConflict }: TableContext, name: string, table: Table): AdapterTable {
	const columns = getColumns(table);

	async function run<Result>(method: string, query: () => Returned<Result>): Promise<Result> {
		for (let attempt = 1; ; attempt++) {
			try {
				return await query();
			} catch (cause) {
				const error = wrapError(driver, `${name}.${method}`, cause);
				if (error.code !== "CONFLICT") throw error;
				onConflict?.(error);
				if (onConflict || attempt === MAX_ATTEMPTS) throw error;
			}
			await backOff(attempt);
		}
	}

	return {
		describe: () => ({ columns: Object.keys(columns), uniqueKeys: uniqueKeys(table, driver.config(table)) }),
		find: ({ where, columns: names, joins = [], orderBy = [], limit, offset }) =>
			run("find", async () => {
				const own = pick(columns, names);
				const joined = joins.map(({ as, table: target, column, references, columns: names }) => {
					const targetTable = tables[target];
					if (!targetTable) throw new Error(`There is no table named "${target}"`);
					// Under another name, as a table can be joined to itself
					const table = driver.alias(targetTable, `nyx_${as.replaceAll(/\W/g, "")}`);
					const targetColumns = getColumns(table);
					return { as, table, on: eq(getColumn(columns, column), getColumn(targetColumns, references)), columns: pick(targetColumns, names) };
				});
				const rows = await queries.select(table, {
					// Drizzle only returns `null` for a joined table without a match if its columns are grouped
					fields: joined.length > 0 ? { $row: own, ...Object.fromEntries(joined.map(({ as, columns }) => [as, columns])) } : own,
					joins: joined,
					where: where && toSQL(columns, where),
					orderBy: orderBy.map(({ column, direction }) => (direction === "asc" ? asc : desc)(getColumn(columns, column))),
					// Databases other than PostgreSQL only accept an offset along with a limit
					limit: limit ?? (offset === undefined ? undefined : Number.MAX_SAFE_INTEGER),
					offset,
				});
				return joined.length > 0 ? rows.map(({ $row, ...others }) => ({ ...(Object($row) as Row), ...others })) : rows;
			}),
		count: (where) => run("count", () => queries.count(table, where && toSQL(columns, where))),
		insert: (row) =>
			run("insert", async () => {
				const inserted = await queries.insert(table, withDefaults(columns, row));
				if (inserted) return inserted;
				throw new Error("The inserted row could not be read back");
			}),
		insertMany: (rows) =>
			run("insertMany", async () => {
				await queries.insertMany(
					table,
					rows.map((row) => withDefaults(columns, row))
				);
			}),
		update: (where, values) => run("update", () => queries.update(table, toSQL(columns, where), withUpdates(columns, values))),
		delete: (where) => run("delete", () => queries.delete(table, toSQL(columns, where))),
	};
}

/** Sets the values Drizzle would generate, so that they are known, and the same if the query runs again. */
function withDefaults(columns: Record<string, Column>, row: object): Row {
	const result: Row = { ...row };
	for (const [name, column] of Object.entries(columns)) {
		if (result[name] !== undefined) continue;
		if (column.defaultFn) result[name] = column.defaultFn();
		else if (column.default === undefined && column.onUpdateFn) result[name] = column.onUpdateFn();
	}
	return result;
}

function withUpdates(columns: Record<string, Column>, values: object): Row {
	const result: Row = { ...values };
	for (const [name, column] of Object.entries(columns)) {
		if (result[name] === undefined && column.onUpdateFn) result[name] = column.onUpdateFn();
	}
	return result;
}

const COMPARISONS = { eq, ne, lt, lte, gt, gte };

/** Never returns an empty condition, which would match every row. */
function toSQL(columns: Record<string, Column>, condition: AdapterCondition): SQL {
	if ("and" in condition) return defined(and(...condition.and.map((item) => toSQL(columns, item))));
	if ("or" in condition) return defined(or(...condition.or.map((item) => toSQL(columns, item))));
	if ("not" in condition) return not(toSQL(columns, condition.not));

	const column = getColumn(columns, condition.column);
	if (condition.operator === "in") return inArray(column, [...condition.value]);
	if (condition.operator === "notIn") return notInArray(column, [...condition.value]);
	if (condition.value === null) {
		if (condition.operator === "eq") return isNull(column);
		if (condition.operator === "ne") return isNotNull(column);
	}
	return COMPARISONS[condition.operator](column, condition.value);
}

function defined(condition: SQL | undefined): SQL {
	if (!condition) throw new Error("The condition is empty");
	return condition;
}

function pick(columns: Record<string, Column>, names: readonly string[]): Record<string, Column> {
	return Object.fromEntries(names.map((name) => [name, getColumn(columns, name)]));
}

function getColumn(columns: Record<string, Column>, name: string): Column {
	const column = Object.hasOwn(columns, name) ? columns[name] : undefined;
	if (!column) throw new Error(`"${name}" is not a column`);
	return column;
}
