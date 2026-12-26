import type { Adapter, Attributes } from "@nyx-auth/core";
import type { Table } from "drizzle-orm";
import { getTableName, getTableUniqueName } from "drizzle-orm";
import type { SessionColumns, UserColumns } from "./rows";

type InferableTable = { $inferSelect: object; $inferInsert: object };

/** The attributes of a table: every column except the base ones managed by nyx-auth. */
type TableAttributes<T extends InferableTable, BaseColumns> = Attributes<
	{ [K in keyof T["$inferSelect"] as Exclude<K, keyof BaseColumns>]: T["$inferSelect"][K] },
	{ [K in keyof T["$inferInsert"] as Exclude<K, keyof BaseColumns>]: T["$inferInsert"][K] }
>;

/** The {@link Adapter} for a pair of tables, typed to their attributes. */
export type TablesAdapter<S extends InferableTable, U extends InferableTable> = Adapter<
	TableAttributes<S, SessionColumns>,
	TableAttributes<U, UserColumns>
>;

// Compared with their schemas, since same-named tables in different schemas can be joined.
export function assertDistinctTables(tables: { sessions: Table; users: Table }): void {
	if (getTableUniqueName(tables.sessions) === getTableUniqueName(tables.users)) {
		throw new Error(`drizzle-adapter: sessions and users must be different tables, both are "${getTableName(tables.sessions)}"`);
	}
}
