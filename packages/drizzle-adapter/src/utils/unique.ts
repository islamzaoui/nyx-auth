import { AdapterError } from "@nyx-auth/core";
import type { Column, Table } from "drizzle-orm";
import { getColumns, getTableName } from "drizzle-orm";

/** The parts of every dialect's `getTableConfig` that can make a column unique. */
interface UniqueConfig {
	primaryKeys: { columns: Column[] }[];
	uniqueConstraints: { columns: Column[] }[];
	indexes: { config: { unique?: boolean; where?: unknown; columns: object[] } }[];
}

/**
 * The columns that identify a single row on their own, by their key in the table.
 *
 * Composite, partial and expression indexes are left out: they allow several
 * rows with the same value in a column.
 */
export function uniqueColumns(table: Table, config: UniqueConfig): Map<string, Column> {
	const keys: object[][] = [...config.primaryKeys, ...config.uniqueConstraints].map((key) => key.columns);
	for (const { config: index } of config.indexes) {
		if (index.unique && !index.where) keys.push(index.columns);
	}

	// Compared by name, as PostgreSQL indexes hold copies of the columns. Expressions have no name.
	const names = new Set<unknown>();
	for (const [column, ...others] of keys) {
		if (column && others.length === 0 && "name" in column) names.add(column.name);
	}

	return new Map(Object.entries(getColumns(table)).filter(([, column]) => column.primary || column.isUnique || names.has(column.name)));
}

/** Returns the unique column named `field`, or throws an {@link AdapterError} if there is none. */
export function getUniqueColumn(table: Table, columns: Map<string, Column>, field: string): Column {
	const column = columns.get(field);
	if (column) return column;

	throw new AdapterError({
		operation: "findUserByUnique",
		code: "FIELD_NOT_UNIQUE",
		cause: new Error(`"${field}" is not a unique column of the "${getTableName(table)}" table. Unique columns: ${[...columns.keys()].join(", ")}`),
	});
}
