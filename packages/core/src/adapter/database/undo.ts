import { describeError, type Logger } from "../../logger";
import type { AdapterCondition, AdapterTable, AdapterTables } from "../adapter";

type Row = Record<string, unknown>;
type Undo = () => Promise<unknown>;

/**
 * Stands in for the transactions of databases without them, such as Cloudflare
 * D1: remembers how to undo each change, and does so if `run` rejects.
 *
 * Others can see the changes before they are undone, and they are kept if the
 * process stops in the meantime.
 */
export async function runWithUndo<Result>(tables: AdapterTables, logger: Logger, run: (tables: AdapterTables) => Promise<Result>): Promise<Result> {
	const undos: Undo[] = [];
	const undoable = Object.fromEntries(Object.entries(tables).map(([name, table]) => [name, withUndo(table, undos)]));
	try {
		// Every table is still there under its name
		return await run(undoable as AdapterTables);
	} catch (error) {
		for (const undo of undos.reverse()) {
			await undo().catch((cause) => logger.warn(`Nyx: failed to undo a change after an error: ${describeError(cause)}`));
		}
		throw error;
	}
}

function withUndo(table: AdapterTable, undos: Undo[]): AdapterTable {
	const { columns, uniqueKeys } = table.describe();
	const find = (where: AdapterCondition) => table.find({ where, columns }) as Promise<Row[]>;

	async function insert(row: object): Promise<object> {
		const inserted = await table.insert(row);
		undos.push(() => table.delete(identify(inserted as Row, columns, uniqueKeys)));
		return inserted;
	}

	return {
		describe: () => table.describe(),
		find: (query) => table.find(query),
		count: (where) => table.count(where),
		insert,
		async insertMany(rows) {
			const keys = rows.map((row) => findKey(row as Row, uniqueKeys));
			if (keys.every((key) => key !== undefined)) {
				await table.insertMany(rows);
				undos.push(async () => {
					for (const key of keys) await table.delete(key);
				});
				return;
			}
			// The database generates the keys, which only `insert` returns
			for (const row of rows) await insert(row);
		},
		async update(where, values) {
			const before = await find(where);
			const count = await table.update(where, values);
			if (count > 0) {
				undos.push(async () => {
					for (const row of before) {
						const previous = Object.fromEntries(Object.keys(values).map((column) => [column, row[column]]));
						await table.update(identify({ ...row, ...values }, columns, uniqueKeys), previous);
					}
				});
			}
			return count;
		},
		async delete(where) {
			const before = await find(where);
			const count = await table.delete(where);
			undos.push(async () => {
				// Otherwise some were deleted by others, and must not come back, e.g. a code that was used
				if (count === before.length) for (const row of before) await table.insert(row);
			});
			return count;
		},
	};
}

/** A condition that only matches the row, or those equal to it if the table has no unique key. */
export function identify(row: Row, columns: readonly string[], uniqueKeys: readonly (readonly string[])[]): AdapterCondition {
	return findKey(row, uniqueKeys) ?? { and: columns.map((column) => ({ column, operator: "eq", value: row[column] ?? null })) };
}

function findKey(row: Row, uniqueKeys: readonly (readonly string[])[]): AdapterCondition | undefined {
	const key = uniqueKeys.find((columns) => columns.every((column) => row[column] !== null && row[column] !== undefined));
	return key && { and: key.map((column) => ({ column, operator: "eq", value: row[column] })) };
}
