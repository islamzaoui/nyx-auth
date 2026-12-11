const SESSION_RESERVED_KEYS = new Set(["id", "userId", "secretHash", "createdAt", "lastVerifiedAt"]);
const USER_RESERVED_KEYS = new Set(["id"]);

export function stripSessionReservedAttributes<A extends object>(attributes: A | undefined): A {
	const result = { ...(attributes ?? {}) } as Record<string, unknown>;
	for (const key of SESSION_RESERVED_KEYS) {
		delete result[key];
	}
	dropUndefinedValues(result);
	return result as A;
}

export function stripUserReservedAttributes<A extends object>(attributes: A | undefined): A {
	const result = { ...(attributes ?? {}) } as Record<string, unknown>;
	for (const key of USER_RESERVED_KEYS) {
		delete result[key];
	}
	dropUndefinedValues(result);
	return result as A;
}

function dropUndefinedValues(values: Record<string, unknown>): void {
	for (const [key, value] of Object.entries(values)) {
		if (value === undefined) {
			delete values[key];
		}
	}
}

/**
 * Returns true when the session secret hash was stored as a binary column.
 *
 * nyx-auth compares hashes byte-wise, so a `secretHash` stored as TEXT (e.g.
 * base64 or hex) can never match. Reading such a row fails closed — the
 * session is treated as invalid, so an unauthenticated caller cannot
 * distinguish an existing session with a misconfigured hash column from a
 * missing session.
 */
export function isSecretHash(secretHash: unknown): secretHash is Uint8Array {
	return secretHash instanceof Uint8Array;
}

/**
 * The parts of a drizzle table definition needed to find its unique columns.
 * Each dialect's `getTableConfig` returns a structure that fits this shape.
 */
export interface UniqueColumnsInput {
	/** The table's columns, keyed by attribute (property) name. */
	columns: Record<string, { name: string; primary: boolean; isUnique: boolean }>;
	indexes: { config: { unique?: boolean; where?: unknown; columns: unknown[] } }[];
	uniqueConstraints: { columns: { name: string }[] }[];
}

/**
 * Returns the attribute names that can be looked up by a single value: non-primary
 * columns that have a `.unique()` constraint, or are the only column of a unique
 * index or unique constraint. Partial unique indexes and composite unique keys do
 * not count, since they do not make one column unique on its own.
 */
export function findUniqueAttributeKeys(input: UniqueColumnsInput): Set<string> {
	const uniqueColumnNames = new Set<string>();

	for (const index of input.indexes) {
		const { unique, where, columns } = index.config;
		const [only] = columns;
		if (unique && where === undefined && columns.length === 1 && hasName(only)) {
			uniqueColumnNames.add(only.name);
		}
	}
	for (const constraint of input.uniqueConstraints) {
		const [only] = constraint.columns;
		if (constraint.columns.length === 1 && only) {
			uniqueColumnNames.add(only.name);
		}
	}

	const keys = new Set<string>();
	for (const [key, column] of Object.entries(input.columns)) {
		if (!column.primary && (column.isUnique || uniqueColumnNames.has(column.name))) {
			keys.add(key);
		}
	}
	return keys;
}

function hasName(value: unknown): value is { name: string } {
	return typeof value === "object" && value !== null && "name" in value && typeof value.name === "string";
}
