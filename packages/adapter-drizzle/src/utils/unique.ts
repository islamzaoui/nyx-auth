import type { Column, Table } from "drizzle-orm";
import { getColumns } from "drizzle-orm";

/** The parts of every dialect's `getTableConfig` that can make a column unique. */
export interface UniqueConfig {
	primaryKeys: { columns: Column[] }[];
	uniqueConstraints: { columns: Column[] }[];
	indexes: { config: { unique?: boolean; where?: unknown; columns: object[] } }[];
}

/**
 * The sets of columns that identify a single row together, by their keys in the table.
 *
 * Partial and expression indexes are left out: they allow several rows with the
 * same values in their columns.
 */
export function uniqueKeys(table: Table, config: UniqueConfig): string[][] {
	const columns = Object.entries(getColumns(table));
	const keys = columns.filter(([, column]) => column.primary || column.isUnique).map(([key]) => [key]);

	const constraints: object[][] = [...config.primaryKeys, ...config.uniqueConstraints].map((key) => key.columns);
	for (const { config: index } of config.indexes) {
		if (index.unique && !index.where) constraints.push(index.columns);
	}
	for (const constraint of constraints) {
		// Compared by name, as PostgreSQL indexes hold copies of the columns. Expressions have no name.
		const key = constraint.map((part) => ("name" in part ? columns.find(([, column]) => column.name === part.name)?.[0] : undefined));
		if (key.length > 0 && key.every((name) => name !== undefined)) keys.push(key);
	}
	return keys;
}
