import type { Adapter, Attributes, SessionColumns, UserColumns } from "@nyx-auth/core";
import type { Table } from "drizzle-orm";
import { getTableName, getTableUniqueName } from "drizzle-orm";

type InferableTable<Select extends object = object> = { $inferSelect: Select; $inferInsert: object };

type InferableTables = { sessions: InferableTable<SessionColumns>; users: InferableTable<UserColumns> };

/** The rows of a table, as a single object type. */
type RowsOf<Table> = Table extends InferableTable
	? Attributes<
			{ [Key in keyof Table["$inferSelect"]]: Table["$inferSelect"][Key] },
			{ [Key in keyof Table["$inferInsert"]]: Table["$inferInsert"][Key] }
		>
	: never;

/** The {@link Adapter} for a set of tables, typed to their rows. */
export type TablesAdapter<Tables extends InferableTables> = Adapter<{
	[Name in keyof Tables]: Name extends "sessions"
		? Attributes<Tables["sessions"]["$inferSelect"], Tables["sessions"]["$inferInsert"]>
		: Name extends "users"
			? Attributes<Tables["users"]["$inferSelect"], Tables["users"]["$inferInsert"]>
			: RowsOf<Tables[Name]>;
}>;

// Compared with their schemas, since same-named tables in different schemas can be joined.
export function assertDistinctTables(tables: Record<string, Table>): void {
	const names = new Map<string, string>();
	for (const [name, table] of Object.entries(tables)) {
		const other = names.get(getTableUniqueName(table));
		if (other) throw new Error(`drizzle-adapter: ${other} and ${name} must be different tables, both are "${getTableName(table)}"`);
		names.set(getTableUniqueName(table), name);
	}
}
