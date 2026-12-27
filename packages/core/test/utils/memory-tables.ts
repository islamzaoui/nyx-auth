import type { AdapterCondition, AdapterTable, Attributes } from "../../src";
import { AdapterError } from "../../src";

export type Row = Record<string, unknown>;

interface TableOptions {
	/** The columns, and the values of those left out when inserting. */
	defaults: Row;
	uniqueKeys: string[][];
}

/** An adapter's tables, stored in memory. They have no transactions, so nyx-auth undoes changes itself. */
export class MemoryTables<Name extends string> {
	readonly rows: Record<Name, Row[]>;
	readonly tables: Record<Name, AdapterTable<Attributes<Row>>>;
	/** The operations that were called, e.g. `users.insert`. */
	calls: string[] = [];
	private readonly failures = new Map<string, unknown>();

	constructor(options: Record<Name, TableOptions>) {
		const names = Object.keys(options) as Name[];
		this.rows = Object.fromEntries(names.map((name) => [name, []])) as unknown as Record<Name, Row[]>;
		this.tables = Object.fromEntries(names.map((name) => [name, this.createTable(name, options[name])])) as Record<
			Name,
			AdapterTable<Attributes<Row>>
		>;
	}

	/** Makes an operation such as `users.insert` fail. */
	fail(operation: string, cause: unknown = new AdapterError({ operation, cause: new Error(`mock failure for ${operation}`) })) {
		this.failures.set(operation, cause);
	}

	clearFailures() {
		this.failures.clear();
	}

	private createTable(name: Name, { defaults, uniqueKeys }: TableOptions): AdapterTable<Attributes<Row>> {
		const run = async <Result>(method: string, operation: () => Result): Promise<Result> => {
			const id = `${name}.${method}`;
			this.calls.push(id);
			if (this.failures.has(id)) throw this.failures.get(id);
			return operation();
		};
		const matching = (where?: AdapterCondition) => this.rows[name].filter((row) => !where || matches(row, where));
		const check = (method: string, row: Row, others: Row[]) => {
			const taken = uniqueKeys.some((key) =>
				others.some((other) => key.every((column) => (row[column] ?? null) !== null && isEqual(row[column], other[column])))
			);
			if (taken) throw new AdapterError({ operation: `${name}.${method}`, code: "UNIQUE_VIOLATION", cause: new Error("duplicate") });
		};
		const insert = (method: string, row: Row) => {
			const stored = { ...defaults, ...row };
			check(method, stored, this.rows[name]);
			this.rows[name].push(stored);
			return { ...stored };
		};

		return {
			describe: () => ({ columns: Object.keys(defaults), uniqueKeys }),
			find: ({ where, columns, joins = [], limit, offset = 0 }) =>
				run("find", () =>
					matching(where)
						.slice(offset, limit === undefined ? undefined : offset + limit)
						.map((row) => {
							const joined = joins.map(({ as, table, column, references, columns }) => {
								const target = this.rows[table as Name].find((other) => isEqual(other[references], row[column]));
								return [as, target ? pick(target, columns) : null];
							});
							return { ...pick(row, columns), ...Object.fromEntries(joined) };
						})
				),
			count: (where) => run("count", () => matching(where).length),
			insert: (row) => run("insert", () => insert("insert", row)),
			insertMany: (rows) =>
				run("insertMany", () => {
					for (const row of rows) insert("insertMany", row);
				}),
			update: (where, values) =>
				run("update", () => {
					const rows = matching(where);
					for (const row of rows) {
						check(
							"update",
							{ ...row, ...values },
							this.rows[name].filter((other) => other !== row)
						);
						Object.assign(row, values);
					}
					return rows.length;
				}),
			delete: (where) =>
				run("delete", () => {
					const deleted = new Set(matching(where));
					this.rows[name] = this.rows[name].filter((row) => !deleted.has(row));
					return deleted.size;
				}),
		};
	}
}

function pick(row: Row, columns: readonly string[]): Row {
	return Object.fromEntries(columns.map((column) => [column, row[column]]));
}

function isEqual(a: unknown, b: unknown): boolean {
	return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
}

function matches(row: Row, condition: AdapterCondition): boolean {
	if ("and" in condition) return condition.and.every((item) => matches(row, item));
	if ("or" in condition) return condition.or.some((item) => matches(row, item));
	if ("not" in condition) return !matches(row, condition.not);
	const value = row[condition.column];
	if (condition.operator === "in") return condition.value.some((item) => isEqual(item, value));
	if (condition.operator === "notIn") return !condition.value.some((item) => isEqual(item, value));
	if (condition.operator === "eq") return isEqual(value, condition.value);
	if (condition.operator === "ne") return !isEqual(value, condition.value);
	const [left, right] = [Number(value), Number(condition.value)];
	return { lt: left < right, lte: left <= right, gt: left > right, gte: left >= right }[condition.operator];
}
