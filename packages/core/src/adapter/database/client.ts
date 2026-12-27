import type { Logger } from "../../logger";
import type { Adapter, AdapterCondition, AdapterJoin, AdapterQuery, AdapterTable, AdapterTables } from "../adapter";
import { AdapterError } from "../error";
import { InvalidQuery } from "./error";
import type { DatabaseRelation, DatabaseTableDefinitions, DatabaseTables } from "./tables";
import type { DatabaseClient } from "./types";
import { identify, runWithUndo } from "./undo";
import { isPlainObject, parseUniqueWhere, parseWhere } from "./where";

type Row = Record<string, unknown>;
type Args = Record<string, unknown>;
type Definitions = Record<string, { name: string; relations?: Record<string, DatabaseRelation> }>;
type Description = ReturnType<AdapterTable["describe"]>;

const RESULT_ARGS = ["select", "omit", "include"];
const METHODS = ["findUnique", "findFirst", "findMany", "count", "create", "createMany", "update", "updateMany", "delete", "deleteMany"] as const;

/** How a {@link Database} client behaves. */
interface ClientOptions {
	/** Leaves out the values of columns that don't exist, rather than throwing. */
	ignoreUnknownData?: boolean;
	/** Turns the `AdapterError` of a query into the error to throw. */
	toError?: (error: AdapterError) => Error;
}

/** Everything nyx-auth reads and writes goes through here, on top of the simple operations of an {@link Adapter}. */
export class Database {
	readonly tables: AdapterTables;
	private readonly adapter: Pick<Adapter, "maxParameters" | "transaction">;
	private readonly logger: Logger;
	private readonly descriptions: Map<string, Description>;
	private readonly inTransaction: boolean;

	constructor(adapter: Adapter, logger: Logger, parent?: Database) {
		this.tables = adapter.tables;
		this.adapter = adapter;
		this.logger = logger;
		this.descriptions = parent?.descriptions ?? new Map();
		this.inTransaction = parent !== undefined;
	}

	get maxParameters(): number {
		return this.adapter.maxParameters ?? 999;
	}

	/** Creates the queries on some of the tables. The definitions must name existing ones. */
	client<Tables extends DatabaseTables>(definitions: DatabaseTableDefinitions<Tables>, options: ClientOptions = {}): DatabaseClient<Tables> {
		const queries = new Queries(this, definitions, options);
		const clients = Object.keys(definitions).map((name) => {
			const methods = METHODS.map((method) => {
				const call = async (args: Args = {}) => {
					try {
						return await queries[method](name, args);
					} catch (cause) {
						const error = cause instanceof InvalidQuery ? new AdapterError({ operation: `${name}.${method}`, code: cause.code, cause }) : cause;
						throw error instanceof AdapterError && options.toError ? options.toError(error) : error;
					}
				};
				return [method, call] as const;
			});
			return [name, Object.fromEntries(methods)] as const;
		});
		// The methods are untyped, as they check their arguments
		return Object.fromEntries(clients) as object as DatabaseClient<Tables>;
	}

	/** Saves or undoes the changes made with `tx`, which is the same database when already in a transaction. */
	async transaction<Result>(run: (tx: Database) => Promise<Result>): Promise<Result> {
		if (this.inTransaction) return run(this);
		const runWith = (tables: AdapterTables) => run(new Database({ tables, maxParameters: this.adapter.maxParameters }, this.logger, this));
		return this.adapter.transaction ? this.adapter.transaction(runWith) : runWithUndo(this.tables, this.logger, runWith);
	}

	describe(name: string): Description {
		const known = this.descriptions.get(name);
		if (known) return known;
		const table = Object.hasOwn(this.tables, name) ? this.tables[name] : undefined;
		if (!table) throw new InvalidQuery(`The adapter has no table named "${name}"`);
		const description = table.describe();
		this.descriptions.set(name, description);
		return description;
	}
}

/** A table, under the name given to it. */
interface Table extends Description {
	/** Its name in the adapter. */
	name: string;
	operations: AdapterTable;
	relations: Record<string, DatabaseRelation>;
}

class Queries {
	private readonly tables = new Map<string, Table>();
	private readonly projections = new Map<string, Projection>();
	private readonly joinsByRelations = new Map<string, AdapterJoin[]>();

	constructor(
		private readonly database: Database,
		private readonly definitions: Definitions,
		private readonly options: ClientOptions
	) {}

	async findUnique(name: string, args: Args): Promise<Row | null> {
		checkArgs(args, ["where", ...RESULT_ARGS]);
		const [row] = await this.find(name, { where: this.uniqueCondition(name, args.where), limit: 1 }, args);
		return row ?? null;
	}

	async findFirst(name: string, args: Args): Promise<Row | null> {
		checkArgs(args, ["where", "orderBy", "skip", ...RESULT_ARGS]);
		const [row] = await this.find(name, { ...this.filters(name, args), limit: 1 }, args);
		return row ?? null;
	}

	async findMany(name: string, args: Args): Promise<Row[]> {
		checkArgs(args, ["where", "orderBy", "take", "skip", ...RESULT_ARGS]);
		return this.find(name, this.filters(name, args), args);
	}

	async count(name: string, args: Args): Promise<number> {
		checkArgs(args, ["where"]);
		return this.table(name).operations.count(this.filters(name, args).where);
	}

	async create(name: string, args: Args): Promise<Row> {
		checkArgs(args, ["data", ...RESULT_ARGS]);
		// Reports a mistake before writing anything
		const { needed } = this.projection(name, args);
		const { row, nested } = this.splitData(name, args.data);

		const insert = async (queries: Queries): Promise<Row> => {
			const created = await queries.insertNested(name, row, nested);
			return queries.finish(name, [pick(created, needed)], args).then(([result]) => result ?? {});
		};
		return nested.length > 0 ? this.transaction(insert) : insert(this);
	}

	async createMany(name: string, args: Args): Promise<{ count: number }> {
		checkArgs(args, ["data"]);
		if (!Array.isArray(args.data)) throw new InvalidQuery("`data` must be a list of rows");
		const rows = args.data.map((data) => this.values(name, data));

		const { columns } = this.table(name);
		const size = Math.max(1, Math.floor(this.database.maxParameters / columns.length));
		const insert = async (queries: Queries) => {
			for (let start = 0; start < rows.length; start += size) {
				await queries.table(name).operations.insertMany(rows.slice(start, start + size));
			}
		};
		await (rows.length > size ? this.transaction(insert) : insert(this));
		return { count: rows.length };
	}

	async update(name: string, args: Args): Promise<Row | null> {
		checkArgs(args, ["where", "data", ...RESULT_ARGS]);
		const where = this.uniqueCondition(name, args.where);
		const values = this.values(name, args.data);
		this.projection(name, args);

		const { columns, uniqueKeys, operations } = this.table(name);
		if (!Object.keys(Object(args.where)).some((column) => Object.hasOwn(values, column))) {
			// Not every MySQL driver counts rows that already had the values, so the count can't tell if there is one
			if (Object.keys(values).length > 0) await operations.update(where, values);
			const [row] = await this.find(name, { where, limit: 1 }, args);
			return row ?? null;
		}

		// The update changes the columns of `where`, so the row is read back by any key that still identifies it
		const [before] = (await operations.find({ where, limit: 1, columns })) as Row[];
		if (!before) return null;
		if (Object.keys(values).length > 0 && (await operations.update(where, values)) === 0) {
			// Some MySQL drivers don't count rows that already had the values
			if ((await operations.count(where)) === 0) return null;
		}

		const [row] = await this.find(name, { where: identify({ ...before, ...values }, columns, uniqueKeys), limit: 1 }, args);
		return row ?? null;
	}

	async updateMany(name: string, args: Args): Promise<{ count: number }> {
		checkArgs(args, ["where", "data"]);
		const where = parseWhere(args.where, this.table(name).columns);
		const values = this.values(name, args.data);
		return {
			count:
				Object.keys(values).length === 0 ? await this.table(name).operations.count(where) : await this.table(name).operations.update(where, values),
		};
	}

	async delete(name: string, args: Args): Promise<Row | null> {
		checkArgs(args, ["where", ...RESULT_ARGS]);
		const where = this.uniqueCondition(name, args.where);
		const [row] = await this.find(name, { where, limit: 1 }, args);
		if (!row) return null;
		// Another call may have deleted it since it was read
		return (await this.table(name).operations.delete(where)) > 0 ? row : null;
	}

	async deleteMany(name: string, args: Args): Promise<{ count: number }> {
		checkArgs(args, ["where"]);
		return { count: await this.table(name).operations.delete(parseWhere(args.where, this.table(name).columns)) };
	}

	private table(name: string): Table {
		let table = this.tables.get(name);
		if (!table) {
			table = this.findTable(name);
			this.tables.set(name, table);
		}
		return table;
	}

	private findTable(name: string): Table {
		const definition = Object.hasOwn(this.definitions, name) ? this.definitions[name] : undefined;
		if (!definition) throw new InvalidQuery(`There is no table named "${name}"`);
		const operations = this.database.tables[definition.name];
		if (!operations) throw new InvalidQuery(`The adapter has no table named "${definition.name}"`);
		return { ...this.database.describe(definition.name), name: definition.name, operations, relations: definition.relations ?? {} };
	}

	/** Runs the callback in a transaction: the current one if there is one already. */
	private transaction<Result>(run: (queries: Queries) => Promise<Result>): Promise<Result> {
		return this.database.transaction((tx) => run(tx === this.database ? this : new Queries(tx, this.definitions, this.options)));
	}

	/** Reads the rows and what `args` asks to return with them. */
	private async find(name: string, query: Omit<AdapterQuery, "columns">, args: Args): Promise<Row[]> {
		const joins = this.joins(name, args.include);
		const rows = await this.table(name).operations.find({
			...query,
			columns: this.projection(name, args).needed,
			...(joins.length > 0 && { joins }),
		});
		return this.finish(
			name,
			rows as Row[],
			args,
			joins.map((join) => join.as)
		);
	}

	/** The included relations that can be read in the same query: those to a single row, without a condition. */
	private joins(name: string, include: unknown): AdapterJoin[] {
		if (include === undefined) return [];
		const key = relationsKey(name, include);
		if (key === undefined) return this.createJoins(name, include);
		let joins = this.joinsByRelations.get(key);
		if (!joins) {
			joins = this.createJoins(name, include);
			this.joinsByRelations.set(key, joins);
		}
		return joins;
	}

	private createJoins(name: string, include: unknown): AdapterJoin[] {
		const { relations } = this.table(name);
		return includeEntries(include).flatMap(([as, options]) => {
			const relation = Object.hasOwn(relations, as) ? relations[as] : undefined;
			if (relation?.type !== "one" || Object.hasOwn(options, "where")) return [];
			const { name: table, uniqueKeys } = this.table(relation.table);
			// Several rows could match otherwise
			if (!uniqueKeys.some((key) => key.length === 1 && key[0] === relation.references)) return [];
			checkArgs(options, ["orderBy", ...RESULT_ARGS]);
			const { needed } = this.projection(relation.table, options);
			const columns = [...new Set([...needed, relation.references])];
			return [{ as, table, column: relation.column, references: relation.references, columns }];
		});
	}

	/** The columns to return, and those to read, which also include the ones that relations refer to. */
	private projection(name: string, args: Args): Projection {
		const key = args.select === undefined && args.omit === undefined ? relationsKey(name, args.include) : undefined;
		if (key === undefined) return this.createProjection(name, args);
		let projection = this.projections.get(key);
		if (!projection) {
			projection = this.createProjection(name, args);
			this.projections.set(key, projection);
		}
		return projection;
	}

	private createProjection(name: string, { select, omit, include }: Args): Projection {
		const { columns, relations } = this.table(name);
		const selected = select === undefined ? columns : checkFlags("select", select, columns);
		const omitted = omit === undefined ? [] : checkFlags("omit", omit, columns);
		const returned = selected.filter((column) => !omitted.includes(column));

		const needed = new Set(returned);
		for (const [relationName] of includeEntries(include)) {
			const relation = Object.hasOwn(relations, relationName) ? relations[relationName] : undefined;
			if (!relation) throw new InvalidQuery(`"${relationName}" is not a relation, in \`include\``);
			needed.add(relation.column);
		}
		if (needed.size === 0) throw new InvalidQuery("At least one column must be returned");
		return { returned, needed: [...needed] };
	}

	/** Loads the included relations, and removes the columns that were only read for them. */
	private async finish(name: string, rows: Row[], args: Args, joined: string[] = []): Promise<Row[]> {
		const { returned } = this.projection(name, args);
		const results = rows.map((row) => pick(row, returned));

		for (const [relationName, options] of includeEntries(args.include)) {
			const relation = this.table(name).relations[relationName];
			if (!relation) continue;
			if (joined.includes(relationName)) {
				const targets = rows.map((row) => row[relationName] as Row | null);
				const found = targets.filter((row) => row !== null);
				const finished = await this.finish(relation.table, found, options);
				let next = 0;
				for (const [index, result] of results.entries()) result[relationName] = targets[index] ? finished[next++] : null;
				continue;
			}
			const related = await this.related(relation, rows, options);
			for (const [index, result] of results.entries()) {
				const matches = related.get(identity(rows[index]?.[relation.column])) ?? [];
				result[relationName] = relation.type === "many" ? matches : (matches[0] ?? null);
			}
		}
		return results;
	}

	/** Reads the rows a relation refers to, by the identity of the column they refer to. */
	private async related(relation: DatabaseRelation, rows: Row[], options: Args): Promise<Map<string, Row[]>> {
		checkArgs(options, ["where", "orderBy", ...RESULT_ARGS]);
		const { where, orderBy } = this.filters(relation.table, options);
		const { needed } = this.projection(relation.table, options);

		const values = new Map<string, unknown>();
		for (const row of rows) {
			const value = row[relation.column];
			if (value !== null && value !== undefined) values.set(identity(value), value);
		}

		const related = new Map<string, Row[]>();
		const unique = [...values.values()];
		// Leaves room for the parameters of `where`
		const size = Math.max(1, Math.min(1000, Math.floor(this.database.maxParameters * 0.8)));
		for (let start = 0; start < unique.length; start += size) {
			const refers: AdapterCondition = { column: relation.references, operator: "in", value: unique.slice(start, start + size) };
			const found = (await this.table(relation.table).operations.find({
				where: where ? { and: [refers, where] } : refers,
				orderBy,
				columns: [...new Set([...needed, relation.references])],
			})) as Row[];
			const finished = await this.finish(relation.table, found, options);
			for (const [index, row] of finished.entries()) {
				const key = identity(found[index]?.[relation.references]);
				const siblings = related.get(key);
				if (siblings) siblings.push(row);
				else related.set(key, [row]);
			}
		}
		return related;
	}

	/** Inserts a row, then the rows of its relations. */
	private async insertNested(name: string, row: Row, nested: NestedRows[]): Promise<Row> {
		const created = (await this.table(name).operations.insert(row)) as Row;
		for (const { relation, rows } of nested) {
			for (const child of rows) {
				const { row, nested } = this.splitData(relation.table, child);
				await this.insertNested(relation.table, { ...row, [relation.references]: created[relation.column] }, nested);
			}
		}
		return created;
	}

	/** Separates the columns to insert from the rows of relations. */
	private splitData(name: string, data: unknown): { row: Row; nested: NestedRows[] } {
		if (!isPlainObject(data)) throw new InvalidQuery("`data` must be an object");
		const { columns, relations } = this.table(name);
		const row: Row = {};
		const nested: NestedRows[] = [];
		for (const [key, value] of Object.entries(data)) {
			if (value === undefined) continue;
			const relation = !columns.includes(key) && Object.hasOwn(relations, key) ? relations[key] : undefined;
			if (!relation) {
				row[key] = value;
				continue;
			}
			if (relation.type !== "many" || !isPlainObject(value) || Object.keys(value).join() !== "create") {
				throw new InvalidQuery(`Only \`create\` on a relation of type "many" is supported, in \`data.${key}\``);
			}
			const rows = Array.isArray(value.create) ? value.create : [value.create];
			// Reports a mistake before writing anything
			for (const child of rows) this.splitData(relation.table, child);
			nested.push({ relation, rows });
		}
		return { row: this.values(name, row), nested };
	}

	/** The values to write, without the `undefined` ones. */
	private values(name: string, data: unknown): Row {
		if (!isPlainObject(data)) throw new InvalidQuery("`data` must be an object");
		const { columns } = this.table(name);
		return Object.fromEntries(
			Object.entries(data).filter(([column, value]) => {
				if (columns.includes(column)) return value !== undefined;
				if (this.options.ignoreUnknownData) return false;
				throw new InvalidQuery(`"${column}" is not a column, in \`data\``);
			})
		);
	}

	private filters(name: string, args: Args): Omit<AdapterQuery, "columns"> {
		const { columns } = this.table(name);
		return {
			// A key set to `undefined` is a mistake that would match every row
			where: Object.hasOwn(args, "where") ? parseWhere(args.where, columns) : undefined,
			orderBy: args.orderBy === undefined ? undefined : parseOrderBy(args.orderBy, columns),
			limit: checkNumber("take", args.take),
			offset: checkNumber("skip", args.skip),
		};
	}

	private uniqueCondition(name: string, where: unknown): AdapterCondition {
		const { columns, uniqueKeys } = this.table(name);
		const condition = parseUniqueWhere(where, columns);
		const given = Object.keys(Object(where));
		if (!uniqueKeys.some((key) => key.every((column) => given.includes(column)))) {
			const keys = uniqueKeys.map((key) => `(${key.join(", ")})`).join(", ");
			throw new InvalidQuery(`(${given.join(", ")}) is not unique in "${name}". Unique keys: ${keys}`, "FIELD_NOT_UNIQUE");
		}
		return condition;
	}
}

/** The columns to return, and those to read. */
interface Projection {
	returned: string[];
	needed: string[];
}

interface NestedRows {
	relation: DatabaseRelation;
	rows: unknown[];
}

function checkArgs(args: Args, allowed: readonly string[]): void {
	if (!isPlainObject(args)) throw new InvalidQuery("The arguments must be an object");
	// A typo such as `wher` would match every row
	const unknown = Object.keys(args).find((key) => !allowed.includes(key));
	if (unknown !== undefined) throw new InvalidQuery(`"${unknown}" is not an argument of this method`);
}

/** The keys of `select` or `omit`, which must all be `true` columns. */
function checkFlags(name: string, flags: unknown, columns: readonly string[]): string[] {
	if (!isPlainObject(flags)) throw new InvalidQuery(`\`${name}\` must be an object`);
	return Object.entries(flags).map(([column, value]) => {
		if (!columns.includes(column)) throw new InvalidQuery(`"${column}" is not a column, in \`${name}\``);
		if (value !== true) throw new InvalidQuery(`"${column}" must be true, in \`${name}\``);
		return column;
	});
}

function checkNumber(name: string, value: unknown): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new InvalidQuery(`\`${name}\` must be a positive integer or 0`);
	return value;
}

function parseOrderBy(orderBy: unknown, columns: readonly string[]): AdapterQuery["orderBy"] {
	return (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((item: unknown) => {
		if (!isPlainObject(item)) throw new InvalidQuery("`orderBy` must be an object or a list of them");
		return Object.entries(item).map(([column, direction]) => {
			if (!columns.includes(column)) throw new InvalidQuery(`"${column}" is not a column, in \`orderBy\``);
			if (direction !== "asc" && direction !== "desc") throw new InvalidQuery(`"${column}" must be "asc" or "desc", in \`orderBy\``);
			return { column, direction };
		});
	});
}

/** The relations to include with their options, `true` being none. */
function includeEntries(include: unknown): [string, Args][] {
	if (include === undefined) return [];
	if (!isPlainObject(include)) throw new InvalidQuery("`include` must be an object");
	return Object.entries(include).map(([name, options]) => {
		if (options === true) return [name, {}];
		if (!isPlainObject(options)) throw new InvalidQuery(`"${name}" must be true or an object, in \`include\``);
		return [name, options];
	});
}

/**
 * Identifies the relations of a query, to only plan it once, unless they have options.
 * There are few of them, as only existing relations are kept.
 */
function relationsKey(name: string, include: unknown): string | undefined {
	if (include === undefined) return name;
	if (!isPlainObject(include) || Object.values(include).some((options) => options !== true)) return undefined;
	return JSON.stringify([name, ...Object.keys(include)]);
}

function pick(row: Row, columns: readonly string[]): Row {
	const result: Row = {};
	for (const column of columns) result[column] = row[column];
	return result;
}

/** Identifies a value to match rows in memory, as dates and binary values are only equal to themselves. */
function identity(value: unknown): string {
	if (value instanceof Date) return `date:${value.getTime()}`;
	if (value instanceof Uint8Array) return `binary:${value.join()}`;
	return `${typeof value}:${String(value)}`;
}
