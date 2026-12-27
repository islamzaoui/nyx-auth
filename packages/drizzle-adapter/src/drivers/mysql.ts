import type { SessionColumns, UserColumns } from "@nyx-auth/core";
import type { ColumnBaseConfig, Table } from "drizzle-orm";
import { and, count, eq, getColumns, is, SQL, sql } from "drizzle-orm";
import type { MySqlAsyncDatabase, MySqlColumn, MySqlTable, MySqlTableWithColumns } from "drizzle-orm/mysql-core";
import { alias, getTableConfig } from "drizzle-orm/mysql-core";
import { type Driver, supportsTransactions } from "../utils/adapter";
import type { Queries, Row, SelectOptions } from "../utils/statements";
import { uniqueKeys } from "../utils/unique";

/** A `NOT NULL` column holding `Data`. */
type RequiredColumn<Data> = MySqlColumn<ColumnBaseConfig<any> & { data: Data; notNull: true }, any>;

/**
 * A MySQL session table definition.
 *
 * Requires base columns `id`, `userId`, `secretHash`, `createdAt` and
 * `lastVerifiedAt`; any additional columns are treated as session
 * attributes.
 */
export type MySQLSessionTable = MySqlTableWithColumns<{
	dialect: "mysql";
	isAlias: boolean;
	columns: { [Key in keyof SessionColumns]: RequiredColumn<SessionColumns[Key]> };
	schema: any;
	name: any;
}>;

/**
 * A MySQL user table definition.
 *
 * Requires a base `id` column; any additional columns are treated as user
 * attributes.
 */
export type MySQLUserTable = MySqlTableWithColumns<{
	dialect: "mysql";
	isAlias: boolean;
	columns: { [Key in keyof UserColumns]: RequiredColumn<UserColumns[Key]> };
	schema: any;
	name: any;
}>;

/** Any other MySQL table, for the plugins that need one. */
export type MySQLPluginTable = MySqlTable<{
	dialect: "mysql";
	isAlias: boolean;
	columns: Record<string, MySqlColumn<any, any>>;
	schema: any;
	name: any;
}>;

/** @param transaction - Runs the callback in a transaction, or just runs it if that isn't possible or needed. */
function createQueries(
	db: MySqlAsyncDatabase<any, any>,
	transaction: <Result>(run: (db: MySqlAsyncDatabase<any, any>) => Promise<Result>) => Promise<Result>
): Queries {
	const select = (table: Table, { fields, joins, where, orderBy, limit, offset }: SelectOptions) => {
		let query = db
			.select(fields as Record<string, MySqlColumn>)
			.from(table as MySqlTable)
			.where(where)
			.orderBy(...orderBy)
			.$dynamic();
		for (const join of joins) query = query.leftJoin(join.table as MySqlTable, join.on);
		if (limit !== undefined) query = query.limit(limit);
		if (offset !== undefined) query = query.offset(offset);
		return query;
	};

	return {
		select(table, options) {
			const query = select(table, options).prepare();
			return (values) => query.execute(values);
		},
		count(table, where) {
			const query = db
				.select({ count: count() })
				.from(table as MySqlTable)
				.where(where)
				.prepare();
			return async (values) => (await query.execute(values))[0]?.count ?? 0;
		},
		// MySQL has no RETURNING, so the inserted row is read back, in the same
		// transaction for a concurrent delete or replica lag not to hide it
		insert: (target, row) => () =>
			transaction(async (tx) => {
				const table = target as MySqlTable;
				const values = await withKeyDefaults(tx, table, row);
				const [generated] = await tx.insert(table).values(values).$returningId();
				const [inserted] = await tx
					.select()
					.from(table)
					.where(findInserted(table, { ...values, ...generated }))
					.limit(1);
				return inserted;
			}),
		insertMany: (table, rows) => () => db.insert(table as MySqlTable).values(rows),
		update(table, where, values) {
			const query = db
				.update(table as MySqlTable)
				.set(values)
				.where(where)
				.prepare();
			return async (values) => affectedRows(await query.execute(values));
		},
		delete(table, where) {
			const query = db
				.delete(table as MySqlTable)
				.where(where)
				.prepare();
			return async (values) => affectedRows(await query.execute(values));
		},
	};
}

/** Computes the defaults that MySQL would give to the columns of unique keys, such as `(uuid())`, to know them. */
async function withKeyDefaults(db: MySqlAsyncDatabase<any, any>, table: MySqlTable, row: Row): Promise<Row> {
	const keys = uniqueKeys(table, getTableConfig(table));
	const columns = getColumns(table);
	const isKnown = (name: string) => row[name] !== undefined || Object(columns[name]).autoIncrement === true;
	if (keys.some((key) => key.every(isKnown))) return row;

	const result = { ...row };
	for (const name of new Set(keys.flat())) {
		const value: unknown = columns[name]?.default;
		if (isKnown(name) || value === undefined) continue;
		if (!is(value, SQL)) result[name] = value;
		else [{ value: result[name] } = { value: undefined }] = await db.select({ value }).from(sql`(select 1) as nyx_default`);
	}
	return result;
}

/** Matches the inserted row by one of its unique keys, or by all of its values if it has none. */
function findInserted(table: MySqlTable, row: Row): SQL | undefined {
	const columns = getColumns(table);
	const isSet = (name: string) => row[name] !== undefined && row[name] !== null;
	const key = uniqueKeys(table, getTableConfig(table)).find((names) => names.every(isSet)) ?? Object.keys(columns).filter(isSet);
	return and(...key.flatMap((name) => (columns[name] ? [eq(columns[name], row[name])] : [])));
}

export function createMySQLDriver(db: MySqlAsyncDatabase<any, any>): Driver {
	const transactions = supportsTransactions(db);
	return {
		dialect: "mysql",
		config: (table) => getTableConfig(table as MySqlTable),
		alias: (table, name) => alias(table as MySqlTable, name),
		queries: createQueries(db, (run) => (transactions ? db.transaction(run) : run(db))),
		...(transactions && { transaction: (run) => db.transaction((tx) => run({ queries: createQueries(tx, (run) => run(tx)) })) }),
		// They read the values, to find the inserted row
		bindsInserts: false,
		maxParameters: 30_000,
	};
}

// MySQL drivers report affected rows differently: the mysql2 driver returns a
// `[ResultSetHeader, FieldPacket[]]` tuple (affectedRows on the header), Bun's an
// array of rows with `affectedRows` as a property, and others (e.g. PlanetScale) a
// plain object with `affectedRows` or `rowsAffected`. Normalize these shapes so
// that results are correct regardless of the driver.
export function affectedRows(result: unknown): number {
	const header: unknown = Array.isArray(result) && !("affectedRows" in result) ? result[0] : result;
	if (typeof header !== "object" || header === null) return 0;
	if ("affectedRows" in header && typeof header.affectedRows === "number") return header.affectedRows;
	if ("rowsAffected" in header && typeof header.rowsAffected === "number") return header.rowsAffected;
	return 0;
}
