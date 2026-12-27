import { AdapterError } from "@nyx-auth/core";
import type { Table } from "drizzle-orm";
import type { Returned, Row } from "./statements";

/** The parts of a synchronous driver that are needed to repeat changes. */
export interface ReplayDriver {
	/** Runs a synchronous callback in a transaction, which is rolled back if it throws. Every query on the connection is part of it. */
	transact(run: () => void): void;
	/** Builds an insert of rows that were read from the table. */
	insertStored(table: Table, rows: Row[]): () => void;
	maxParameters: number;
}

/** Runs the queries of a transaction. */
export interface Replay {
	read<Result>(query: () => Returned<Result>): Returned<Result>;
	insert(table: Table, query: () => Returned<Row | undefined>): Row | undefined;
	/** The query has to return the stored rows. */
	insertMany(table: Table, query: () => Returned<unknown>): void;
	/** The query returns the number of rows it applies to. */
	change(query: () => Returned<number>): number;
}

interface Change {
	run(): void;
	/** Set for inserts, to merge them with the next ones. */
	inserted?: { table: Table; rows: Row[] };
}

/** Thrown to roll back a transaction whose result is already known. */
const ROLLBACK = Symbol("rollback");

/**
 * Runs an asynchronous transaction on a synchronous SQLite driver.
 *
 * These drivers have a single connection. If a transaction stayed open while
 * the callback waits, every other query of the application would become part of
 * it, and be undone with it. Drizzle doesn't even keep it open: it commits as
 * soon as the callback returns its promise.
 *
 * So nothing stays open: each query runs in a transaction of its own, after
 * repeating the previous changes, and is rolled back right away. Once the
 * callback resolves, all of the changes are repeated and saved at once.
 *
 * This makes a transaction slower with each change, so repeating them has to be
 * cheap: queries are only built once, and inserts in a row are merged.
 *
 * Others may change the same rows in the meantime. If repeating a change then
 * has another result, a `CONFLICT` is thrown to run the callback again.
 */
export async function runReplayed<Result>(driver: ReplayDriver, run: (replay: Replay) => Promise<Result>): Promise<Result> {
	const changes: Change[] = [];

	const repeat = () => {
		for (const change of changes) {
			try {
				change.run();
			} catch (cause) {
				throw new AdapterError({ operation: "transaction", code: "CONFLICT", cause });
			}
		}
	};

	/** Runs a query after the previous changes, and rolls everything back. */
	function preview<Output>(query: () => Returned<Output>): Output {
		let output: { value: Output } | undefined;
		try {
			driver.transact(() => {
				repeat();
				output = { value: sync(query()) };
				throw ROLLBACK;
			});
		} catch (error) {
			if (error !== ROLLBACK || !output) throw error;
		}
		if (!output) throw new Error("The query was not run");
		return output.value;
	}

	/** Repeats an insert with the stored rows, whose generated values the callback may have used. */
	const repeatInsert = (table: Table, inserted: Row[]) => {
		let rows = inserted;
		// Only merged with as many rows or fewer, so that each row is merged a few times rather than with every insert
		for (let last = changes.at(-1)?.inserted; last?.table === table && last.rows.length <= rows.length; last = changes.at(-1)?.inserted) {
			const merged = [...last.rows, ...rows];
			if (merged.length * Object.keys(merged[0] ?? {}).length > driver.maxParameters) break;
			rows = merged;
			changes.pop();
		}
		// Built when it is first repeated, as it may be merged before
		let insert: (() => void) | undefined;
		changes.push({
			run() {
				insert ??= driver.insertStored(table, rows);
				insert();
			},
			inserted: { table, rows },
		});
	};

	const result = await run({
		read: (query) => (changes.length === 0 ? query() : preview(query)),
		insert(table, query) {
			const inserted = preview(query);
			if (inserted) repeatInsert(table, [inserted]);
			return inserted;
		},
		insertMany(table, query) {
			const inserted = preview(query);
			if (!Array.isArray(inserted)) throw new Error("The inserted rows were not returned");
			if (inserted.length > 0) repeatInsert(table, inserted);
		},
		change(query) {
			const expected = preview(query);
			changes.push({
				run() {
					const count = sync(query());
					if (count !== expected) throw new Error(`A change applies to ${count} rows instead of ${expected}`);
				},
			});
			return expected;
		},
	});

	if (changes.length > 0) driver.transact(repeat);
	return result;
}

/** The queries are synchronous, which their types can't tell. */
function sync<Output>(output: Returned<Output>): Output {
	if (typeof output === "object" && output !== null && "then" in output) throw new Error("The driver is not synchronous");
	return output;
}
