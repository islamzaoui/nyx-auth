import type { AdapterErrorCode } from "@nyx-auth/core";
import { AdapterError } from "@nyx-auth/core";
import { DrizzleQueryError } from "drizzle-orm";

export type Dialect = "sqlite" | "postgres" | "mysql";
type DriverError = Error & { code?: unknown; errno?: unknown };

// PostgreSQL drivers expose the SQLSTATE as `code`, except Bun's, which uses `errno`.
const PG_CODES: Record<string, AdapterErrorCode> = {
	"23505": "UNIQUE_VIOLATION",
	"23503": "FOREIGN_KEY_VIOLATION",
	"23001": "FOREIGN_KEY_VIOLATION",
	"40001": "CONFLICT",
	"40P01": "CONFLICT",
};

const MYSQL_CODES: Record<string, AdapterErrorCode> = {
	"1062": "UNIQUE_VIOLATION",
	"1586": "UNIQUE_VIOLATION",
	"1216": "FOREIGN_KEY_VIOLATION",
	"1217": "FOREIGN_KEY_VIOLATION",
	"1451": "FOREIGN_KEY_VIOLATION",
	"1452": "FOREIGN_KEY_VIOLATION",
	"1213": "CONFLICT",
};

function classify(dialect: Dialect, error: DriverError): AdapterErrorCode | undefined {
	switch (dialect) {
		case "postgres":
			return PG_CODES[String(error.code)] ?? PG_CODES[String(error.errno)];
		case "mysql":
			return MYSQL_CODES[String(error.errno)];
		case "sqlite":
			// Error codes differ between SQLite drivers, but they all keep SQLite's own message.
			if (error.message.includes("UNIQUE constraint failed")) return "UNIQUE_VIOLATION";
			if (error.message.includes("FOREIGN KEY constraint failed")) return "FOREIGN_KEY_VIOLATION";
			// Another connection is writing
			if (/database (table )?is locked/.test(error.message)) return "CONFLICT";
			return undefined;
	}
}

/** Wraps a failed query in an {@link AdapterError}, deriving its code from the driver error. */
export function toAdapterError(dialect: Dialect, operation: string, cause: unknown): AdapterError {
	let code: AdapterErrorCode | undefined;
	for (let error = cause; error instanceof Error && !code; error = error.cause) {
		// Drizzle's wrapper is skipped: its message contains the query parameters, which are user input.
		if (!(error instanceof DrizzleQueryError)) code = classify(dialect, error);
	}
	return new AdapterError({ operation, code, cause });
}
