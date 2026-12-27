import type { AdapterCondition } from "../adapter";
import { InvalidQuery } from "./error";

const OPERATORS = { equals: "eq", not: "ne", in: "in", notIn: "notIn", lt: "lt", lte: "lte", gt: "gt", gte: "gte" } as const;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null) return false;
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

/**
 * Turns a `where` argument into a condition. Anything that could match more
 * rows than intended is rejected: unknown columns and operators, `undefined`
 * values, and empty conditions.
 */
export function parseWhere(where: unknown, columns: readonly string[]): AdapterCondition {
	if (!isPlainObject(where)) throw new InvalidQuery("`where` must be an object");

	const conditions = Object.entries(where).flatMap(([key, value]) => {
		if (value === undefined) throw new InvalidQuery(`"${key}" is undefined in \`where\``);
		if (columns.includes(key)) return parseColumn(key, value);

		switch (key) {
			case "AND":
				return [{ and: parseList(key, value, columns) }];
			case "OR":
				return [{ or: parseList(key, value, columns) }];
			case "NOT":
				// Like Prisma: none of the conditions of a list may match
				return parseList(key, value, columns).map((condition) => ({ not: condition }));
			default:
				throw new InvalidQuery(`"${key}" is not a column`);
		}
	});
	return all(conditions);
}

/** Turns the `where` argument of a unique lookup into a condition: only values are accepted, not operators. */
export function parseUniqueWhere(where: unknown, columns: readonly string[]): AdapterCondition {
	if (!isPlainObject(where)) throw new InvalidQuery("`where` must be an object");
	for (const [key, value] of Object.entries(where)) {
		if (!columns.includes(key)) throw new InvalidQuery(`"${key}" is not a column`, "FIELD_NOT_UNIQUE");
		if (value === null || isPlainObject(value) || Array.isArray(value)) throw new InvalidQuery(`"${key}" must be a value to look up a unique row`);
	}
	return parseWhere(where, columns);
}

function parseList(key: string, value: unknown, columns: readonly string[]): AdapterCondition[] {
	const list = Array.isArray(value) ? value : [value];
	if (list.length === 0) throw new InvalidQuery(`"${key}" is empty in \`where\``);
	return list.map((where) => parseWhere(where, columns));
}

function parseColumn(column: string, filter: unknown): AdapterCondition[] {
	if (!isPlainObject(filter)) return [{ column, operator: "eq", value: filter }];

	const conditions = Object.entries(filter).map(([key, value]): AdapterCondition => {
		if (!isOperator(key)) throw new InvalidQuery(`"${key}" is not an operator, in \`where.${column}\``);
		const operator = OPERATORS[key];
		if (value === undefined) throw new InvalidQuery(`"${key}" is undefined in \`where.${column}\``);

		if (operator === "in" || operator === "notIn") {
			if (!Array.isArray(value) || value.some((item) => item === undefined || item === null)) {
				throw new InvalidQuery(`"${key}" must be a list of values in \`where.${column}\``);
			}
			return { column, operator, value };
		}
		if (value === null && operator !== "eq" && operator !== "ne") throw new InvalidQuery(`"${key}" is null in \`where.${column}\``);
		return { column, operator, value };
	});
	return [all(conditions, `where.${column}`)];
}

function isOperator(key: string): key is keyof typeof OPERATORS {
	return Object.hasOwn(OPERATORS, key);
}

function all(conditions: AdapterCondition[], name = "where"): AdapterCondition {
	const [first, ...others] = conditions;
	if (!first) throw new InvalidQuery(`\`${name}\` is empty`);
	return others.length === 0 ? first : { and: conditions };
}
