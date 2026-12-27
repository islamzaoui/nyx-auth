import type { DatabaseTables } from "./tables";

type OneOrMany<T> = T | T[];
type RowOf<Tables extends DatabaseTables, Table extends keyof Tables> = Tables[Table]["select"];
type InsertOf<Tables extends DatabaseTables, Table extends keyof Tables> = Tables[Table]["insert"];
type RelationsOf<Tables extends DatabaseTables, Table extends keyof Tables> = Tables[Table]["relations"];

/** The conditions on a column. A row must match all of them. */
export interface DatabaseFilter<Value> {
	equals?: Value;
	/** Never matches rows whose column is `NULL`, as in SQL. `not: null` matches all the others. */
	not?: Value;
	in?: readonly NonNullable<Value>[];
	notIn?: readonly NonNullable<Value>[];
	lt?: NonNullable<Value>;
	lte?: NonNullable<Value>;
	gt?: NonNullable<Value>;
	gte?: NonNullable<Value>;
}

/**
 * Matches rows by their columns, with a value or a {@link DatabaseFilter}. A row
 * must match every key. Unlike in Prisma, an empty condition or an `undefined`
 * value throws rather than matching every row.
 */
export type DatabaseWhere<Row> = { [Column in keyof Row]?: Row[Column] | DatabaseFilter<Row[Column]> } & {
	AND?: OneOrMany<DatabaseWhere<Row>>;
	OR?: DatabaseWhere<Row>[];
	NOT?: OneOrMany<DatabaseWhere<Row>>;
};

/** The columns of a unique key, and optionally others, by value. */
export type DatabaseUniqueWhere<Row> = { [Column in keyof Row]?: NonNullable<Row[Column]> };

export type DatabaseOrderBy<Row> = OneOrMany<{ [Column in keyof Row]?: "asc" | "desc" }>;

/** The relations to load along with a row, by name. */
export type DatabaseInclude<Tables extends DatabaseTables, Table extends keyof Tables> = {
	[Name in keyof RelationsOf<Tables, Table>]?: RelationsOf<Tables, Table>[Name]["table"] extends infer Target extends keyof Tables
		?
				| true
				| {
						where?: DatabaseWhere<RowOf<Tables, Target>>;
						orderBy?: DatabaseOrderBy<RowOf<Tables, Target>>;
						select?: { [Column in keyof RowOf<Tables, Target>]?: true };
						omit?: { [Column in keyof RowOf<Tables, Target>]?: true };
						include?: DatabaseInclude<Tables, Target>;
				  }
		: never;
};

type SelectedColumns<Row, Options> = Exclude<
	Options extends { select: infer Select } ? keyof Select : keyof Row,
	Options extends { omit: infer Omitted } ? keyof Omitted : never
>;

type Included<Tables extends DatabaseTables, Table extends keyof Tables, Include> = {
	[Name in keyof Include & keyof RelationsOf<Tables, Table>]: RelationsOf<Tables, Table>[Name] extends {
		type: infer Type;
		table: infer Target extends keyof Tables;
	}
		? Type extends "many"
			? IncludedRow<Tables, Target, Include[Name]>[]
			: IncludedRow<Tables, Target, Include[Name]> | null
		: never;
};

type IncludedRow<Tables extends DatabaseTables, Table extends keyof Tables, Options> = DatabaseResult<
	Tables,
	Table,
	SelectedColumns<RowOf<Tables, Table>, Options> & keyof RowOf<Tables, Table>,
	Options extends { include: infer Include } ? Include : Record<never, never>
>;

type Flatten<T> = { [Key in keyof T]: T[Key] } & {};

/** A row with the selected columns and the included relations. */
export type DatabaseResult<Tables extends DatabaseTables, Table extends keyof Tables, Column extends keyof RowOf<Tables, Table>, Include> = Flatten<
	Pick<RowOf<Tables, Table>, Column> & Included<Tables, Table, Include>
>;

/** A row to insert, with rows of its `many` relations to insert along with it. */
export type DatabaseCreateData<Tables extends DatabaseTables, Table extends keyof Tables> = InsertOf<Tables, Table> & {
	[Name in keyof RelationsOf<Tables, Table> as RelationsOf<Tables, Table>[Name]["type"] extends "many" ? Name : never]?: RelationsOf<
		Tables,
		Table
	>[Name] extends { table: infer Target extends keyof Tables; references: infer References extends string }
		? { create: OneOrMany<DatabaseNestedData<Tables, Target, References>> }
		: never;
};

/** Leaves out the column that refers to the parent, which is set by nyx-auth. */
type DatabaseNestedData<Tables extends DatabaseTables, Table extends keyof Tables, References extends string> = {
	[Key in keyof DatabaseCreateData<Tables, Table> as Exclude<Key, References>]: DatabaseCreateData<Tables, Table>[Key];
};

/** What to return of the rows. */
interface ResultOptions<Tables extends DatabaseTables, Table extends keyof Tables, Select extends PropertyKey, Omitted extends PropertyKey, Include> {
	/** Only returns these columns. */
	select?: Record<Select, true>;
	/** Returns every column but these. */
	omit?: Record<Omitted, true>;
	/** Also returns these relations. */
	include?: Include & { [Name in Exclude<keyof Include, keyof RelationsOf<Tables, Table>>]: never };
}

/**
 * Queries on a table, in the style of Prisma.
 *
 * For plugins, methods throw a `NyxError` on failure. Its `cause` is an
 * `AdapterError` with the reason, e.g. `UNIQUE_VIOLATION` for a duplicate.
 */
export interface DatabaseTableClient<Tables extends DatabaseTables, Table extends keyof Tables> {
	/**
	 * Fetches a row by a unique key, including composite ones, or `null`.
	 *
	 * @throws {NyxError} With the code `FIELD_NOT_UNIQUE` if `where` doesn't have
	 * all the columns of a unique key, whatever rows are stored.
	 */
	findUnique<
		Select extends keyof RowOf<Tables, Table> = keyof RowOf<Tables, Table>,
		Omitted extends keyof RowOf<Tables, Table> = never,
		const Include extends DatabaseInclude<Tables, Table> = Record<never, never>,
	>(
		args: { where: DatabaseUniqueWhere<RowOf<Tables, Table>> } & ResultOptions<Tables, Table, Select, Omitted, Include>
	): Promise<DatabaseResult<Tables, Table, Exclude<Select, Omitted>, Include> | null>;

	/** Fetches the first row that matches, or `null`. Set `orderBy` to choose which one is first. */
	findFirst<
		Select extends keyof RowOf<Tables, Table> = keyof RowOf<Tables, Table>,
		Omitted extends keyof RowOf<Tables, Table> = never,
		const Include extends DatabaseInclude<Tables, Table> = Record<never, never>,
	>(
		args?: { where?: DatabaseWhere<RowOf<Tables, Table>>; orderBy?: DatabaseOrderBy<RowOf<Tables, Table>>; skip?: number } & ResultOptions<
			Tables,
			Table,
			Select,
			Omitted,
			Include
		>
	): Promise<DatabaseResult<Tables, Table, Exclude<Select, Omitted>, Include> | null>;

	/** Fetches the rows that match, or every row without `where`. */
	findMany<
		Select extends keyof RowOf<Tables, Table> = keyof RowOf<Tables, Table>,
		Omitted extends keyof RowOf<Tables, Table> = never,
		const Include extends DatabaseInclude<Tables, Table> = Record<never, never>,
	>(
		args?: {
			where?: DatabaseWhere<RowOf<Tables, Table>>;
			orderBy?: DatabaseOrderBy<RowOf<Tables, Table>>;
			take?: number;
			skip?: number;
		} & ResultOptions<Tables, Table, Select, Omitted, Include>
	): Promise<DatabaseResult<Tables, Table, Exclude<Select, Omitted>, Include>[]>;

	/** Counts the rows that match, or every row without `where`. */
	count(args?: { where?: DatabaseWhere<RowOf<Tables, Table>> }): Promise<number>;

	/**
	 * Inserts a row and returns it. Rows of its `many` relations can be inserted
	 * along with it, in a transaction: `data: { name, members: { create: [...] } }`.
	 */
	create<
		Select extends keyof RowOf<Tables, Table> = keyof RowOf<Tables, Table>,
		Omitted extends keyof RowOf<Tables, Table> = never,
		const Include extends DatabaseInclude<Tables, Table> = Record<never, never>,
	>(
		args: { data: DatabaseCreateData<Tables, Table> } & ResultOptions<Tables, Table, Select, Omitted, Include>
	): Promise<DatabaseResult<Tables, Table, Exclude<Select, Omitted>, Include>>;

	/** Inserts any number of rows, all or none, and returns how many. */
	createMany(args: { data: InsertOf<Tables, Table>[] }): Promise<{ count: number }>;

	/**
	 * Updates a row by a unique key and returns it, or `null` if there is none.
	 * Values set to `undefined` are left untouched.
	 *
	 * @throws {NyxError} With the code `FIELD_NOT_UNIQUE`, see `findUnique`.
	 */
	update<
		Select extends keyof RowOf<Tables, Table> = keyof RowOf<Tables, Table>,
		Omitted extends keyof RowOf<Tables, Table> = never,
		const Include extends DatabaseInclude<Tables, Table> = Record<never, never>,
	>(
		args: { where: DatabaseUniqueWhere<RowOf<Tables, Table>>; data: Partial<InsertOf<Tables, Table>> } & ResultOptions<
			Tables,
			Table,
			Select,
			Omitted,
			Include
		>
	): Promise<DatabaseResult<Tables, Table, Exclude<Select, Omitted>, Include> | null>;

	/** Updates the rows that match, and returns how many. Values set to `undefined` are left untouched. */
	updateMany(args: { where: DatabaseWhere<RowOf<Tables, Table>>; data: Partial<InsertOf<Tables, Table>> }): Promise<{ count: number }>;

	/**
	 * Deletes a row by a unique key and returns it, or `null` if there is none.
	 * When several calls compete for a row, only one of them returns it, e.g. to
	 * use a code only once.
	 *
	 * @throws {NyxError} With the code `FIELD_NOT_UNIQUE`, see `findUnique`.
	 */
	delete<
		Select extends keyof RowOf<Tables, Table> = keyof RowOf<Tables, Table>,
		Omitted extends keyof RowOf<Tables, Table> = never,
		const Include extends DatabaseInclude<Tables, Table> = Record<never, never>,
	>(
		args: { where: DatabaseUniqueWhere<RowOf<Tables, Table>> } & ResultOptions<Tables, Table, Select, Omitted, Include>
	): Promise<DatabaseResult<Tables, Table, Exclude<Select, Omitted>, Include> | null>;

	/** Deletes the rows that match, and returns how many. */
	deleteMany(args: { where: DatabaseWhere<RowOf<Tables, Table>> }): Promise<{ count: number }>;
}

/** Queries on tables, by the names given to them. */
export type DatabaseClient<Tables extends DatabaseTables> = {
	readonly [Table in keyof Tables]: DatabaseTableClient<Tables, Table>;
};
