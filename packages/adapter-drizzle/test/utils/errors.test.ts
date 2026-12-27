import { describe, expect, test } from "bun:test";

import { DrizzleQueryError } from "drizzle-orm";

import { toAdapterError } from "../../src/utils/errors";

function driverError(fields: object, message = "driver error") {
	return new DrizzleQueryError("insert into users", [], Object.assign(new Error(message), fields));
}

describe("toAdapterError", () => {
	test.each([
		["postgres", { code: "23505" }, "UNIQUE_VIOLATION"],
		["postgres", { code: "ERR_POSTGRES_SERVER_ERROR", errno: "23505" }, "UNIQUE_VIOLATION"],
		["postgres", { code: "23503" }, "FOREIGN_KEY_VIOLATION"],
		["postgres", { code: "57014" }, "DATABASE_ERROR"],
		["mysql", { code: "ER_DUP_ENTRY", errno: 1062 }, "UNIQUE_VIOLATION"],
		["mysql", { code: "ER_NO_REFERENCED_ROW_2", errno: 1452 }, "FOREIGN_KEY_VIOLATION"],
		["mysql", { code: "ER_LOCK_DEADLOCK", errno: 1213 }, "CONFLICT"],
		["postgres", { code: "40P01" }, "CONFLICT"],
		["postgres", { code: "40001" }, "CONFLICT"],
	] as const)("classifies a %s error with %o as %s", (dialect, fields, code) => {
		const cause = driverError(fields);
		const error = toAdapterError(dialect, "insertUser", cause);

		expect(error.code).toBe(code);
		expect(error.operation).toBe("insertUser");
		expect(error.cause).toBe(cause);
	});

	test("ignores constraint messages that only appear in the query parameters", () => {
		const cause = new DrizzleQueryError("insert into users", ["UNIQUE constraint failed"], new Error("disk I/O error"));

		expect(toAdapterError("sqlite", "insertUser", cause).code).toBe("DATABASE_ERROR");
	});

	test("falls back to DATABASE_ERROR for a non-error cause", () => {
		expect(toAdapterError("sqlite", "insertUser", "boom").code).toBe("DATABASE_ERROR");
	});
});
