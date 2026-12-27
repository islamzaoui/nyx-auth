import type { AdapterCondition, AdapterQuery } from "@nyx-auth/core";
import type { Column, SQL, Table } from "drizzle-orm";
import {
	and,
	asc,
	desc,
	eq,
	getColumns,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	isSQLWrapper,
	lt,
	lte,
	ne,
	not,
	notInArray,
	or,
	Param,
	Placeholder,
} from "drizzle-orm";
import type { Driver } from "./adapter";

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

/** A query that is built. The values are those of its placeholders, by name. */
export type Statement<Result> = (values: Row) => Returned<Result>;

/**
 * Builds the queries that each dialect writes in its own way, on a connection or
 * a transaction. Conditions and rows can contain placeholders, except for the rows
 * of `insertMany`, and those of `insert` if `Driver.bindsInserts` is false.
 */
export interface Queries {
	select(table: Table, options: SelectOptions): Statement<Row[]>;
	count(table: Table, where: SQL | undefined): Statement<number>;
	/** Returns the stored row, if it could be read. */
	insert(table: Table, row: Row): Statement<Row | undefined>;
	/** Can return the stored rows. */
	insertMany(table: Table, rows: Row[]): Statement<unknown>;
	/** Returns the number of rows that matched. */
	update(table: Table, where: SQL, values: Row): Statement<number>;
	/** Returns the number of rows deleted. */
	delete(table: Table, where: SQL): Statement<number>;
}

/** The queries of a table, ready to run. */
export interface Statements {
	table: Table;
	find(query: AdapterQuery): () => Returned<Row[]>;
	count(where: AdapterCondition | undefined): () => Returned<number>;
	insert(row: object): () => Returned<Row | undefined>;
	insertMany(rows: readonly object[]): () => Returned<unknown>;
	update(where: AdapterCondition, values: object): () => Returned<number>;
	delete(where: AdapterCondition): () => Returned<number>;
}

/**
 * Building a query takes longer than running it on a local database, so with
 * `reuse`, it is only built once for all those that differ by their values.
 * That isn't worth it for the few queries of a transaction.
 */
export function createStatements(driver: Driver, queries: Queries, tables: Record<string, Table>, table: Table, reuse: boolean): Statements {
	const columns = getColumns(table);

	function toSelect({ where, columns: names, joins = [], orderBy = [], limit, offset }: AdapterQuery, bind: Bind): SelectOptions {
		const own = pick(columns, names);
		const joined = joins.map(({ as, table: target, column, references, columns: names }) => {
			const targetTable = tables[target];
			if (!targetTable) throw new Error(`There is no table named "${target}"`);
			// Under another name, as a table can be joined to itself
			const table = driver.alias(targetTable, `nyx_${as.replaceAll(/\W/g, "")}`);
			const targetColumns = getColumns(table);
			return { as, table, on: eq(getColumn(columns, column), getColumn(targetColumns, references)), columns: pick(targetColumns, names) };
		});
		return {
			// Drizzle only returns `null` for a joined table without a match if its columns are grouped
			fields: joined.length > 0 ? { $row: own, ...Object.fromEntries(joined.map(({ as, columns }) => [as, columns])) } : own,
			joins: joined,
			where: where && toSQL(columns, where, bind),
			orderBy: orderBy.map(({ column, direction }) => (direction === "asc" ? asc : desc)(getColumn(columns, column))),
			// Databases other than PostgreSQL only accept an offset along with a limit
			limit: limit ?? (offset === undefined ? undefined : Number.MAX_SAFE_INTEGER),
			offset,
		};
	}

	const finds = createCache<Row[]>(reuse);
	const counts = createCache<number>(reuse);
	const inserts = createCache<Row | undefined>(reuse && driver.bindsInserts);
	const updates = createCache<number>(reuse);
	const deletes = createCache<number>(reuse);

	return {
		table,
		find: (query) => {
			const { where, columns, joins, orderBy, limit, offset } = query;
			return finds({ where, shape: [columns, joins, orderBy, limit, offset] }, (bind) => queries.select(table, toSelect(query, bind)));
		},
		count: (where) => counts({ where }, (bind) => queries.count(table, where && toSQL(columns, where, bind))),
		insert: (row) => inserts({ row: withDefaults(columns, row) }, (_, row) => queries.insert(table, row)),
		insertMany(rows) {
			const statement = queries.insertMany(
				table,
				rows.map((row) => withDefaults(columns, row))
			);
			return () => statement({});
		},
		update: (where, values) =>
			updates({ where, row: withUpdates(columns, values) }, (bind, row) => queries.update(table, toSQL(columns, where, bind), row)),
		delete: (where) => deletes({ where }, (bind) => queries.delete(table, toSQL(columns, where, bind))),
	};
}

/** Creates what stands for a value of `where`. */
type Bind = (column: Column, value: unknown) => unknown;

interface Parts {
	where?: AdapterCondition | undefined;
	row?: Row;
	/** Anything else that makes it another query. */
	shape?: unknown;
}

/** Enough for the queries of an application, unless it generates them. */
const MAX_STATEMENTS = 100;

/** Keeps the statements of one kind of query, by everything but their values. */
function createCache<Result>(reuse: boolean) {
	const statements = new Map<string, Statement<Result>>();

	return ({ where, row = {}, shape }: Parts, build: (bind: Bind, row: Row) => Statement<Result>): (() => Returned<Result>) => {
		const values: Row = {};
		const key = reuse ? toKey(where, row, shape, values) : undefined;
		if (key === undefined) {
			const statement = build((_, value) => value, row);
			return () => statement({});
		}

		let statement = statements.get(key);
		if (!statement) {
			// In the order of `toKey`
			let index = 0;
			const placeholders = Object.keys(row).map((name) => [name, row[name] === undefined ? undefined : new Placeholder(`r_${name}`)]);
			statement = build((column) => new Param(new Placeholder(`w${index++}`), column), Object.fromEntries(placeholders));
			if (statements.size < MAX_STATEMENTS) statements.set(key, statement);
		}
		const execute = statement;
		return () => execute(values);
	};
}

/**
 * Identifies the queries that only differ by their values, which are added to
 * `values`. Returns nothing if the query can't be reused, as it contains a list
 * of values or an SQL expression.
 */
function toKey(where: AdapterCondition | undefined, row: Row, shape: unknown, values: Row): string | undefined {
	let count = 0;
	let reusable = true;
	const describe = (condition: AdapterCondition): unknown => {
		if ("and" in condition) return ["and", ...condition.and.map(describe)];
		if ("or" in condition) return ["or", ...condition.or.map(describe)];
		if ("not" in condition) return ["not", describe(condition.not)];
		const { column, operator, value } = condition;
		if (value === null) return [column, operator, null];
		if (operator === "in" || operator === "notIn" || isSQLWrapper(value)) reusable = false;
		values[`w${count++}`] = value;
		return [column, operator];
	};

	const names: string[] = [];
	for (const name of Object.keys(row)) {
		const value = row[name];
		// Drizzle then uses the default of the column
		if (value === undefined) continue;
		if (isSQLWrapper(value)) reusable = false;
		names.push(name);
		values[`r_${name}`] = value;
	}
	const key = JSON.stringify([where && describe(where), names, shape]);
	return reusable ? key : undefined;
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
function toSQL(columns: Record<string, Column>, condition: AdapterCondition, bind: Bind): SQL {
	if ("and" in condition) return defined(and(...condition.and.map((item) => toSQL(columns, item, bind))));
	if ("or" in condition) return defined(or(...condition.or.map((item) => toSQL(columns, item, bind))));
	if ("not" in condition) return not(toSQL(columns, condition.not, bind));

	const column = getColumn(columns, condition.column);
	if (condition.operator === "in") return inArray(column, [...condition.value]);
	if (condition.operator === "notIn") return notInArray(column, [...condition.value]);
	if (condition.value === null) {
		if (condition.operator === "eq") return isNull(column);
		if (condition.operator === "ne") return isNotNull(column);
	}
	return COMPARISONS[condition.operator](column, bind(column, condition.value));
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
