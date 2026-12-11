/**
 * Returns true when `error` (or any error in its `cause` chain, since drizzle
 * wraps driver errors) is a SQLite unique constraint violation.
 */
export function isUniqueViolation(error: unknown): boolean {
	for (let current = error; current instanceof Error; current = current.cause) {
		if ("code" in current && current.code === "SQLITE_CONSTRAINT_UNIQUE") return true;
	}
	return false;
}
