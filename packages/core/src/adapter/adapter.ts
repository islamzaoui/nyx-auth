import type { AdapterError } from "./error";
import type { Attributes, SessionColumns, UserColumns } from "./models";

/**
 * Which rows a query applies to. Already checked by nyx-auth: columns exist,
 * values are defined, and only `eq` and `ne` can compare with `null`, meaning
 * `IS NULL` and `IS NOT NULL`. `and` and `or` are never empty, but the `value`
 * of `in` and `notIn` can be, which matches no row and every row.
 */
export type AdapterCondition =
	| { column: string; operator: "eq" | "ne" | "lt" | "lte" | "gt" | "gte"; value: unknown }
	| { column: string; operator: "in" | "notIn"; value: readonly unknown[] }
	| { and: AdapterCondition[] }
	| { or: AdapterCondition[] }
	| { not: AdapterCondition };

/** A row of another table to return along with each row, as with a `LEFT JOIN`. */
export interface AdapterJoin {
	/** The property to return the joined row in, or `null` if there is none. */
	as: string;
	/** The name of the table to join, which can be the queried one. */
	table: string;
	/** The column of the queried table that holds the `references` column. */
	column: string;
	/** The column of the joined table to match, which is unique. */
	references: string;
	/** The columns to return of the joined row. Always includes `references`. */
	columns: readonly string[];
}

/** The rows to read. */
export interface AdapterQuery {
	/** Omitted to match every row. */
	where?: AdapterCondition;
	/** The columns to return, never empty. */
	columns: readonly string[];
	/** Rows of other tables to return with each row. */
	joins?: readonly AdapterJoin[];
	/** Columns to sort by, the first one taking precedence. */
	orderBy?: readonly { column: string; direction: "asc" | "desc" }[];
	/** The maximum number of rows to return. */
	limit?: number;
	/** The number of rows to skip. Can be set without `limit`. */
	offset?: number;
}

/**
 * The operations on a table that nyx-auth builds everything on. Methods throw an
 * {@link AdapterError} on failure.
 *
 * @typeParam Table - The shape of the rows.
 */
export interface AdapterTable<Table extends Attributes = Attributes> {
	/** Describes the table. Called on first use, then remembered. */
	describe(): {
		/** The names of every column. */
		columns: readonly string[];
		/** The sets of columns that identify a single row, i.e. the primary key and unique constraints. */
		uniqueKeys: readonly (readonly string[])[];
	};
	/** Returns the matching rows, with the requested columns and joins only. */
	find(query: AdapterQuery): Promise<Partial<Table["select"]>[]>;
	count(where?: AdapterCondition): Promise<number>;
	/** Inserts a row and returns it as stored, with every column. */
	insert(row: Table["insert"]): Promise<Table["select"]>;
	/** Inserts several rows, at least one, in a single statement. */
	insertMany(rows: Table["insert"][]): Promise<void>;
	/** Updates the matching rows, and returns how many matched. `values` is never empty. */
	update(where: AdapterCondition, values: Partial<Table["insert"]>): Promise<number>;
	/** Deletes the matching rows, and returns how many were deleted. */
	delete(where: AdapterCondition): Promise<number>;
}

/** The {@link Attributes} of the tables of an adapter, by name. The insert ones include the same columns. */
export type TableAttributes = {
	[name: string]: Attributes;
	sessions: Attributes<SessionColumns, object>;
	users: Attributes<UserColumns, object>;
};

/** An {@link AdapterTable} for each table, by name. */
export type AdapterTables<Tables extends TableAttributes = TableAttributes> = {
	readonly [Name in keyof Tables]: AdapterTable<Tables[Name]>;
};

/**
 * Connects nyx-auth to a database.
 *
 * Implement this interface to support a new database, or use an existing
 * implementation such as `@nyx-auth/drizzle-adapter`.
 *
 * @typeParam Tables - The {@link Attributes} of the `sessions` and `users`
 * tables, and of any others that plugins need, by name.
 */
export interface Adapter<Tables extends TableAttributes = TableAttributes> {
	readonly tables: AdapterTables<Tables>;

	/**
	 * The maximum number of parameters in a statement. nyx-auth splits larger ones.
	 *
	 * @defaultValue `999`
	 */
	readonly maxParameters?: number;

	/**
	 * Calls `run` with tables whose changes are all saved if it resolves, and all
	 * undone if it rejects. The error it rejects with is thrown as is.
	 *
	 * May call `run` again after undoing its changes, if they conflicted with
	 * concurrent ones.
	 *
	 * Leave it out if the database has no transactions. nyx-auth then undoes
	 * the changes itself, one by one.
	 */
	transaction?<Result>(run: (tables: AdapterTables<Tables>) => Promise<Result>): Promise<Result>;
}

/** The {@link Attributes} of the tables of an adapter, read from their methods. */
export type AdapterTablesAttributes<A> = A extends { tables: infer Tables }
	? {
			[Name in keyof Tables]: Tables[Name] extends { insert(row: infer Insert extends object): Promise<infer Select extends object> }
				? Attributes<Select, Insert>
				: never;
		}
	: never;

/** The attributes of a table: every column except those managed by nyx-auth. */
type WithoutColumns<Table, Columns> =
	Table extends Attributes<infer Select, infer Insert>
		? Attributes<
				{ [Key in keyof Select as Exclude<Key, keyof Columns>]: Select[Key] },
				{ [Key in keyof Insert as Exclude<Key, keyof Columns>]: Insert[Key] }
			>
		: never;

/** The {@link Attributes} of the sessions of an adapter. */
export type AdapterSessionAttributes<A> = WithoutColumns<AdapterTablesAttributes<A>["sessions" & keyof AdapterTablesAttributes<A>], SessionColumns>;

/** The {@link Attributes} of the users of an adapter. */
export type AdapterUserAttributes<A> = WithoutColumns<AdapterTablesAttributes<A>["users" & keyof AdapterTablesAttributes<A>], UserColumns>;
