import { describe, expect, test } from "bun:test";
import { isSecretHash, isUniqueViolation, normalizeBinary } from "../src/drivers/shared";

describe("isSecretHash", () => {
	test("accepts Uint8Array and Buffer", () => {
		expect(isSecretHash(new Uint8Array(32))).toBe(true);
		expect(isSecretHash(Buffer.alloc(32))).toBe(true);
	});

	test("rejects non-binary values", () => {
		expect(isSecretHash("c2VjcmV0")).toBe(false);
		expect(isSecretHash(null)).toBe(false);
		expect(isSecretHash(undefined)).toBe(false);
	});
});

describe("normalizeBinary", () => {
	test("keeps Uint8Array and Buffer as they are", () => {
		const bytes = new Uint8Array([1, 2, 3]);
		const buffer = Buffer.from([1, 2, 3]);
		expect(normalizeBinary(bytes)).toBe(bytes);
		expect(normalizeBinary(buffer)).toBe(buffer);
	});

	test("converts ArrayBuffer to Uint8Array", () => {
		const result = normalizeBinary(new Uint8Array([1, 2, 3]).buffer);
		expect(result).toBeInstanceOf(Uint8Array);
		expect([...(result as Uint8Array)]).toEqual([1, 2, 3]);
	});

	test("converts other ArrayBufferViews, honoring their offset and length", () => {
		const view = new DataView(new Uint8Array([9, 1, 2, 3, 9]).buffer, 1, 3);
		const result = normalizeBinary(view);
		expect(result).toBeInstanceOf(Uint8Array);
		expect([...(result as Uint8Array)]).toEqual([1, 2, 3]);
	});

	test("leaves non-binary values alone so they still fail closed", () => {
		expect(normalizeBinary("c2VjcmV0")).toBe("c2VjcmV0");
		expect(normalizeBinary(null)).toBeNull();
		expect(normalizeBinary([1, 2, 3])).toEqual([1, 2, 3]);
	});
});

function driverError(fields: Record<string, unknown>, message = "driver error"): Error {
	return Object.assign(new Error(message), fields);
}

describe("isUniqueViolation", () => {
	test.each([
		["bun:sqlite / better-sqlite3 unique", { code: "SQLITE_CONSTRAINT_UNIQUE" }],
		["bun:sqlite / better-sqlite3 primary key", { code: "SQLITE_CONSTRAINT_PRIMARYKEY" }],
		["pg / postgres.js", { code: "23505" }],
		["mysql2", { code: "ER_DUP_ENTRY", errno: 1062 }],
		["libsql extended code (string)", { code: "SQLITE_CONSTRAINT", extendedCode: "SQLITE_CONSTRAINT_UNIQUE" }],
		["libsql extended code (number)", { code: "SQLITE_CONSTRAINT", extendedCode: 2067 }],
		["sqlite primary key extended code", { code: "SQLITE_CONSTRAINT", extendedCode: 1555 }],
		["mysql-compatible serverless errno", { errno: 1062 }],
		["sqlite errno", { errno: 2067 }],
	])("detects %s", (_name, fields) => {
		expect(isUniqueViolation(driverError(fields))).toBe(true);
	});

	test.each([
		["D1 sqlite message", "D1_ERROR: UNIQUE constraint failed: users.username: SQLITE_CONSTRAINT"],
		["mysql message", "Duplicate entry 'alice' for key 'users.username'"],
		["postgres message", 'duplicate key value violates unique constraint "users_username_key"'],
	])("falls back to the %s", (_name, message) => {
		expect(isUniqueViolation(driverError({}, message))).toBe(true);
	});

	test("follows the cause chain", () => {
		const wrapped = new Error("Failed query", { cause: driverError({ code: "23505" }) });
		expect(isUniqueViolation(new Error("outer", { cause: wrapped }))).toBe(true);
	});

	test("rejects other errors and non-errors", () => {
		expect(isUniqueViolation(driverError({ code: "23503" }))).toBe(false);
		expect(isUniqueViolation(driverError({ code: "SQLITE_CONSTRAINT_FOREIGNKEY", extendedCode: 787 }))).toBe(false);
		expect(isUniqueViolation(driverError({ errno: 1452 }, "Cannot add or update a child row"))).toBe(false);
		expect(isUniqueViolation(new Error("boom"))).toBe(false);
		expect(isUniqueViolation("23505")).toBe(false);
		expect(isUniqueViolation(null)).toBe(false);
	});
});
