/**
 * How a table refers to another one, by the names given to them.
 *
 * - `many`: rows of `table` refer to this one. `column` is the column of this
 *   table that their `references` column holds.
 * - `one`: this table refers to a row of `table`. `column` is the column of this
 *   table that holds its `references` column.
 */
export interface DatabaseRelation {
	type: "one" | "many";
	table: string;
	column: string;
	references: string;
}

/**
 * The type of a table, as the code that queries it sees it.
 *
 * @typeParam Name - Its name in the adapter. Plugins let the application choose it with an option.
 * @typeParam Select - The columns to read.
 * @typeParam Insert - The columns to write. A table that requires others is rejected.
 * @typeParam Relations - Its relations to the other tables, by name.
 */
export interface DatabaseTable<
	Name extends string = string,
	Select extends object = object,
	Insert extends object = Select,
	Relations extends Record<string, DatabaseRelation> = Record<never, never>,
> {
	name: Name;
	select: Select;
	insert: Insert;
	relations: Relations;
}

/** Tables, by the names given to them. */
export type DatabaseTables = Record<string, DatabaseTable<string, object, object, Record<string, DatabaseRelation>>>;

/** What is known about tables at runtime, checked against their types. */
export type DatabaseTableDefinitions<Tables extends DatabaseTables> = {
	readonly [Table in keyof Tables]: { readonly name: Tables[Table]["name"] } & (Record<never, never> extends Tables[Table]["relations"]
		? { readonly relations?: Tables[Table]["relations"] }
		: { readonly relations: Tables[Table]["relations"] });
};
