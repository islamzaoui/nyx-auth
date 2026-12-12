import { describe, expect, test } from "bun:test";
import { getColumns } from "drizzle-orm";
import { getTableConfig, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import {
	describeUniqueViolation,
	explicitPrimaryKeyNames,
	findUniqueAttributeKeys,
	guardForeignKeyViolation,
	isForeignKeyViolation,
	isSecretHash,
	isUniqueViolation,
	normalizeBinary,
	postgresIdentifier,
	primaryKeyInfo,
	userForeignKeyNames,
} from "../src/drivers/shared";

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

const usersTable = sqliteTable("users", {
	id: text("id").primaryKey(),
	email: text("email_address").notNull().unique(),
	tenant: text("tenant").notNull(),
});
const columns = getColumns(usersTable);

function dbError(message: string, fields: Record<string, unknown>): Error {
	return Object.assign(new Error(message), fields);
}

describe("describeUniqueViolation", () => {
	test("reads the constraint and fields from a PostgreSQL error, mapping column names to attributes", () => {
		const error = dbError("duplicate key value violates unique constraint", {
			code: "23505",
			constraint: "users_email_address_key",
			detail: "Key (email_address)=(a@b.c) already exists.",
		});
		expect(describeUniqueViolation(error, columns)).toEqual({ primaryKey: false, constraint: "users_email_address_key", fields: ["email"] });
	});

	test("finds the database error inside a wrapping error", () => {
		const inner = dbError("UNIQUE constraint failed: users.email_address, users.tenant", { code: "SQLITE_CONSTRAINT_UNIQUE" });
		const wrapped = new Error("Failed query", { cause: inner });
		expect(describeUniqueViolation(wrapped, columns)).toEqual({ primaryKey: false, fields: ["email", "tenant"] });
	});

	test("flags a SQLite primary key collision", () => {
		const error = dbError("UNIQUE constraint failed: users.id", { code: "SQLITE_CONSTRAINT_PRIMARYKEY" });
		expect(describeUniqueViolation(error, columns)).toEqual({ primaryKey: true, fields: ["id"] });
	});

	test("flags a PostgreSQL primary key collision from the violated columns", () => {
		const error = dbError("duplicate key", { code: "23505", constraint: "users_pkey", detail: "Key (id)=(x) already exists." });
		expect(describeUniqueViolation(error, columns).primaryKey).toBe(true);
	});

	test("reads the key name from a MySQL error and flags PRIMARY", () => {
		const taken = dbError("Duplicate entry 'a@b.c' for key 'users.email'", { code: "ER_DUP_ENTRY", errno: 1062 });
		expect(describeUniqueViolation(taken, columns)).toEqual({ primaryKey: false, constraint: "users.email" });

		const primary = dbError("Duplicate entry 'x' for key 'users.PRIMARY'", { code: "ER_DUP_ENTRY", errno: 1062 });
		expect(describeUniqueViolation(primary, columns)).toEqual({ primaryKey: true, constraint: "users.PRIMARY" });

		const legacy = dbError("Duplicate entry 'x' for key 'PRIMARY'", { code: "ER_DUP_ENTRY", errno: 1062 });
		expect(describeUniqueViolation(legacy, columns).primaryKey).toBe(true);
	});

	test("returns no details for an error that is not a unique violation", () => {
		expect(describeUniqueViolation(new Error("boom"), columns)).toEqual({ primaryKey: false });
	});
});

describe("isForeignKeyViolation", () => {
	test("recognizes SQLite, PostgreSQL and MySQL missing-reference errors, also wrapped", () => {
		expect(isForeignKeyViolation(dbError("FOREIGN KEY constraint failed", { code: "SQLITE_CONSTRAINT_FOREIGNKEY" }))).toBe(true);
		expect(isForeignKeyViolation(dbError("FOREIGN KEY constraint failed", { code: "SQLITE_CONSTRAINT" }))).toBe(true);
		expect(isForeignKeyViolation(dbError("insert violates foreign key constraint", { code: "23503" }))).toBe(true);
		expect(isForeignKeyViolation(dbError("Cannot add or update a child row", { code: "ER_NO_REFERENCED_ROW_2", errno: 1452 }))).toBe(true);
		expect(isForeignKeyViolation(new Error("Failed query", { cause: dbError("x", { errno: 1452 }) }))).toBe(true);
	});

	test("ignores other errors, including deleting a referenced row", () => {
		expect(isForeignKeyViolation(new Error("boom"))).toBe(false);
		expect(isForeignKeyViolation(dbError("Cannot delete or update a parent row", { code: "ER_ROW_IS_REFERENCED_2", errno: 1451 }))).toBe(false);
		expect(isForeignKeyViolation(dbError("duplicate", { code: "23505" }))).toBe(false);
	});
});

describe("classification by message", () => {
	test("does not match a wrapper whose message only repeats a query parameter", () => {
		const driver = dbError("other failure", { code: "23503" });
		const wrapper = new Error("Failed query: insert into users values ($1) params: UNIQUE constraint failed", { cause: driver });
		expect(isUniqueViolation(wrapper)).toBe(false);
		expect(isForeignKeyViolation(new Error("Failed query params: foreign key constraint fails", { cause: dbError("x", {}) }))).toBe(false);
	});

	test("still matches the message of the innermost error", () => {
		const wrapper = new Error("Failed query", { cause: new Error("UNIQUE constraint failed: users.email_address") });
		expect(isUniqueViolation(wrapper)).toBe(true);
	});
});

describe("primary key detection", () => {
	test("flags a PostgreSQL primary key by its default constraint name when detail is omitted", () => {
		const error = dbError("duplicate key value violates unique constraint", { code: "23505", constraint: "users_pkey" });
		expect(describeUniqueViolation(error, columns, "users").primaryKey).toBe(true);
		expect(describeUniqueViolation(error, columns, "accounts").primaryKey).toBe(false);
	});

	test("judges a unique constraint named like the primary key by its reported columns", () => {
		const error = dbError("duplicate key value violates unique constraint", {
			code: "23505",
			constraint: "users_pkey",
			detail: "Key (email_address)=(a@b.c) already exists.",
		});
		expect(describeUniqueViolation(error, columns, "users").primaryKey).toBe(false);
	});

	test("uses an explicitly named primary key instead of the default name", () => {
		const named = dbError("duplicate key value violates unique constraint", { code: "23505", constraint: "users_id_pk" });
		expect(describeUniqueViolation(named, columns, "users", { names: ["users_id_pk"], columns: [] }).primaryKey).toBe(true);
		const defaultName = dbError("duplicate key value violates unique constraint", { code: "23505", constraint: "users_pkey" });
		expect(describeUniqueViolation(defaultName, columns, "users", { names: ["users_id_pk"], columns: [] }).primaryKey).toBe(false);
	});

	test("flags a primary key declared at table level, which does not set the column's primary flag", () => {
		const tableLevel = sqliteTable("users", { id: text("id").notNull(), email: text("email_address").notNull().unique() }, (t) => [
			primaryKey({ name: "users_id_pk", columns: [t.id] }),
		]);
		const tableColumns = getColumns(tableLevel);
		const pk = primaryKeyInfo(getTableConfig(tableLevel).primaryKeys);
		expect(pk).toEqual({ names: ["users_id_pk"], columns: ["id"] });

		const idTaken = dbError("duplicate key value violates unique constraint", {
			code: "23505",
			constraint: "users_id_pk",
			detail: "Key (id)=(x) already exists.",
		});
		expect(describeUniqueViolation(idTaken, tableColumns, "users", pk)).toEqual({ primaryKey: true, constraint: "users_id_pk", fields: ["id"] });

		const emailTaken = dbError("duplicate key value violates unique constraint", {
			code: "23505",
			constraint: "users_email_address_key",
			detail: "Key (email_address)=(a@b.c) already exists.",
		});
		expect(describeUniqueViolation(emailTaken, tableColumns, "users", pk).primaryKey).toBe(false);
	});

	test("postgresIdentifier truncates to 63 bytes at a character boundary", () => {
		expect(postgresIdentifier("sessions_user_id_users_id_fk")).toBe("sessions_user_id_users_id_fk");
		const long = `${"a".repeat(50)}_sessions_user_id_users_id_fk`;
		expect(postgresIdentifier(long)).toBe(long.slice(0, 63));
		// "é" is two bytes in UTF-8: 40 of them are 80 bytes, cut to 31 characters (62 bytes).
		expect(postgresIdentifier("é".repeat(40))).toBe("é".repeat(31));
	});

	test("explicitPrimaryKeyNames keeps only the names that were set", () => {
		expect(explicitPrimaryKeyNames([{ name: "users_id_pk", columns: [] }, { columns: [] }])).toEqual(["users_id_pk"]);
	});

	test("excludes a unique column that is part of a table-level primary key", () => {
		const keys = findUniqueAttributeKeys({
			columns: {
				id: { name: "id", primary: false, isUnique: true },
				email: { name: "email_address", primary: false, isUnique: true },
			},
			indexes: [],
			uniqueConstraints: [],
			primaryKeys: [{ columns: [{ name: "id" }] }],
		});
		expect([...keys]).toEqual(["email"]);
	});
});

describe("guardForeignKeyViolation", () => {
	const sessionsTable = sqliteTable("sessions", {
		id: text("id").primaryKey(),
		userId: text("user_id").notNull(),
		tenantId: text("tenant_id").notNull(),
	});

	test("converts a violation of the userId reference", async () => {
		const error = dbError("insert violates foreign key constraint", {
			code: "23503",
			detail: 'Key ("user_id")=(u1) is not present in table "users".',
		});
		await expect(guardForeignKeyViolation(sessionsTable, () => Promise.reject(error))).rejects.toMatchObject({ code: "FOREIGN_KEY_VIOLATION" });
	});

	test("converts a name-only violation of a declared userId foreign key", async () => {
		const users = sqliteTable("users", { id: text("id").primaryKey() });
		const sessions = sqliteTable("sessions", {
			id: text("id").primaryKey(),
			userId: text("user_id")
				.notNull()
				.references(() => users.id),
		});
		const names = userForeignKeyNames(sessions, getTableConfig(sessions).foreignKeys);
		expect(names).toEqual(["sessions_user_id_users_id_fk"]);
		const error = dbError("insert violates foreign key constraint", { code: "23503", constraint: "sessions_user_id_users_id_fk" });
		await expect(guardForeignKeyViolation(sessions, () => Promise.reject(error), names)).rejects.toMatchObject({ code: "FOREIGN_KEY_VIOLATION" });
	});

	test("leaves a name-only violation of another constraint unchanged", async () => {
		const users = sqliteTable("users", { id: text("id").primaryKey() });
		const tenants = sqliteTable("tenants", { id: text("id").primaryKey() });
		const sessions = sqliteTable("sessions", {
			id: text("id").primaryKey(),
			userId: text("user_id")
				.notNull()
				.references(() => users.id),
			tenantId: text("tenant_id")
				.notNull()
				.references(() => tenants.id),
		});
		const names = userForeignKeyNames(sessions, getTableConfig(sessions).foreignKeys);
		const error = dbError("insert violates foreign key constraint", { code: "23503", constraint: "sessions_tenant_id_tenants_id_fk" });
		await expect(guardForeignKeyViolation(sessions, () => Promise.reject(error), names)).rejects.toBe(error);
	});

	test("leaves a violation of another reference unchanged", async () => {
		const error = dbError("insert violates foreign key constraint", {
			code: "23503",
			detail: 'Key ("tenant_id")=(t1) is not present in table "tenants".',
		});
		await expect(guardForeignKeyViolation(sessionsTable, () => Promise.reject(error))).rejects.toBe(error);
	});
});
