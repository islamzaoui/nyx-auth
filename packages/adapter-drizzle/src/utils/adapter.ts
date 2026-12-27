import type { Adapter, AdapterTable, AdapterTables, TableAttributes } from "@nyx-auth/core";
import { AdapterError } from "@nyx-auth/core";
import type { Table } from "drizzle-orm";
import { entityKind, getColumns } from "drizzle-orm";
import { type Dialect, toAdapterError } from "./errors";
import type { Replay } from "./replay";
import { createStatements, type Queries, type Returned, type Row, type Statements } from "./statements";
import { type UniqueConfig, uniqueKeys } from "./unique";

export interface Driver {
	dialect: Dialect;
	/** The dialect's `getTableConfig`. */
	config(table: Table): UniqueConfig;
	/** The dialect's `alias`. */
	alias(table: Table, name: string): Table;
	queries: Queries;
	/** Left out if the driver has no transactions, for nyx-auth to undo the changes itself. */
	transaction?<Result>(run: (tx: Transaction) => Promise<Result>): Promise<Result>;
	/** Whether the row given to `Queries.insert` can contain placeholders. */
	bindsInserts: boolean;
	maxParameters: number;
}

/** Where the queries of a transaction run. */
export type Transaction = { queries: Queries } | { replay: Replay };

/** Drivers that run each query in its own HTTP request, or in its own transaction. */
const WITHOUT_TRANSACTIONS = new Set([
	"SQLiteD1Session",
	"NeonHttpSession",
	"XataHttpSession",
	"PgRemoteSession",
	"MySqlRemoteSession",
	"SQLiteRemoteSession",
]);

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
	const createAll = (queries: Queries, reuse: boolean) =>
		Object.entries(tables).map(([name, table]) => [name, createStatements(driver, queries, tables, table, reuse)] as const);
	const statements = createAll(driver.queries, true);

	const createTables = (all: typeof statements, transaction?: TransactionContext) =>
		// The rows are typed from the tables by the factories
		Object.fromEntries(
			all.map(([name, statements]) => [name, createTable(driver, name, statements, transaction)])
		) as object as AdapterTables<Tables>;

	async function transaction<Result>(
		begin: NonNullable<Driver["transaction"]>,
		run: (tables: AdapterTables<Tables>) => Promise<Result>
	): Promise<Result> {
		for (let attempt = 1; ; attempt++) {
			let conflict: AdapterError | undefined;
			let aborted: AdapterError | undefined;
			let thrown: { error: unknown } | undefined;
			try {
				return await begin(async (tx) => {
					const onError = (error: AdapterError) => {
						if (error.code === "CONFLICT") conflict ??= error;
						// PostgreSQL then undoes everything on commit, which some drivers don't report
						else if (driver.dialect === "postgres") aborted ??= error;
					};
					try {
						const result = await run(
							"replay" in tx ? createTables(statements, { onError, replay: tx.replay }) : createTables(createAll(tx.queries, false), { onError })
						);
						// Its changes are lost, even if `run` handled the error
						if (conflict ?? aborted) throw conflict ?? aborted;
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
		tables: createTables(statements),
		maxParameters: driver.maxParameters,
		...(begin && { transaction: <Result>(run: (tables: AdapterTables<Tables>) => Promise<Result>) => transaction(begin, run) }),
	};
}

function wrapError(driver: Driver, operation: string, cause: unknown): AdapterError {
	return cause instanceof AdapterError ? cause : toAdapterError(driver.dialect, operation, cause);
}

interface TransactionContext {
	/** Receives the failures of queries, as the transaction has to be run again after a conflict. */
	onError(error: AdapterError): void;
	replay?: Replay;
}

function createTable(driver: Driver, name: string, statements: Statements, { onError, replay }: Partial<TransactionContext> = {}): AdapterTable {
	const { table } = statements;

	async function run<Result>(method: string, query: () => Returned<Result>): Promise<Result> {
		for (let attempt = 1; ; attempt++) {
			try {
				return await query();
			} catch (cause) {
				const error = wrapError(driver, `${name}.${method}`, cause);
				onError?.(error);
				if (error.code !== "CONFLICT" || onError || attempt === MAX_ATTEMPTS) throw error;
			}
			await backOff(attempt);
		}
	}

	const read = <Result>(query: () => Returned<Result>) => (replay ? replay.read(query) : query());
	const change = (query: () => Returned<number>) => (replay ? replay.change(query) : query());

	return {
		describe: () => ({ columns: Object.keys(getColumns(table)), uniqueKeys: uniqueKeys(table, driver.config(table)) }),
		find: (query) =>
			run("find", async () => {
				const rows = await read(statements.find(query));
				return query.joins?.length ? rows.map(({ $row, ...others }) => Object.assign($row as Row, others)) : rows;
			}),
		count: (where) => run("count", () => read(statements.count(where))),
		insert: (row) =>
			run("insert", async () => {
				const query = statements.insert(row);
				const inserted = await (replay ? replay.insert(table, query) : query());
				if (inserted) return inserted;
				throw new Error("The inserted row could not be read back");
			}),
		insertMany: (rows) =>
			run("insertMany", async () => {
				const query = statements.insertMany(rows);
				await (replay ? replay.insertMany(table, query) : query());
			}),
		update: (where, values) => run("update", () => change(statements.update(where, values))),
		delete: (where) => run("delete", () => change(statements.delete(where))),
	};
}
