import { AdapterError } from "@nyx-auth/core";
import type { Queries, Returned, Row } from "./adapter";

/** Runs a synchronous callback in a transaction, which is rolled back if it throws. */
type Transact = <Result>(run: (queries: Queries) => Result) => Result;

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
 * Others may change the same rows in the meantime. If repeating a change then
 * has another result, a `CONFLICT` is thrown to run the callback again.
 */
export async function runReplayed<Result>(queries: Queries, transact: Transact, run: (queries: Queries) => Promise<Result>): Promise<Result> {
	const changes: ((queries: Queries) => void)[] = [];

	const repeat = (queries: Queries) => {
		for (const change of changes) {
			try {
				change(queries);
			} catch (cause) {
				throw new AdapterError({ operation: "transaction", code: "CONFLICT", cause });
			}
		}
	};

	/** Runs a query after the previous changes, and rolls everything back. */
	function preview<Output>(query: (queries: Queries) => Returned<Output>): Output {
		let output: { value: Output } | undefined;
		try {
			transact((queries) => {
				repeat(queries);
				output = { value: sync(query(queries)) };
				throw ROLLBACK;
			});
		} catch (error) {
			if (error !== ROLLBACK || !output) throw error;
		}
		if (!output) throw new Error("The query was not run");
		return output.value;
	}

	const read = <Output>(query: (queries: Queries) => Returned<Output>) => (changes.length === 0 ? query(queries) : preview(query));

	/** Repeats an insert with the stored rows, whose generated values the callback may have used. */
	const repeatInsert = (table: Parameters<Queries["insertMany"]>[0], rows: Row[]) => {
		changes.push((queries) => {
			queries.insertMany(table, rows);
		});
	};

	const expectCount = (count: Returned<number>, expected: number) => {
		if (count !== expected) throw new Error(`A change applies to ${String(count)} rows instead of ${expected}`);
	};

	const result = await run({
		select: (table, options) => read((queries) => queries.select(table, options)),
		count: (table, where) => read((queries) => queries.count(table, where)),
		insert(table, row) {
			const inserted = preview((queries) => queries.insert(table, row));
			if (inserted) repeatInsert(table, [inserted]);
			return inserted;
		},
		insertMany(table, rows) {
			repeatInsert(table, preview((queries) => queries.insertMany(table, rows)) as Row[]);
		},
		update(table, where, values) {
			const count = preview((queries) => queries.update(table, where, values));
			changes.push((queries) => expectCount(queries.update(table, where, values), count));
			return count;
		},
		delete(table, where) {
			const count = preview((queries) => queries.delete(table, where));
			changes.push((queries) => expectCount(queries.delete(table, where), count));
			return count;
		},
	});

	if (changes.length > 0) transact(repeat);
	return result;
}

/** The queries given to `transact` are synchronous, which their types can't tell. */
function sync<Output>(output: Returned<Output>): Output {
	if (typeof output === "object" && output !== null && "then" in output) throw new Error("The driver is not synchronous");
	return output;
}
