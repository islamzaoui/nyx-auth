import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { AdapterError } from "@nyx-auth/core";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { blob, integer, sqliteTable, text, unique, uniqueIndex } from "drizzle-orm/sqlite-core";
import { DrizzleAdapter } from "../src";
import { runAdapterConformance } from "./conformance";

function expectResult<T>(result: T): NonNullable<T> {
	expect(result).not.toBeNull();
	return result as NonNullable<T>;
}

runAdapterConformance("sqlite", async () => {
	const sqlite = new Database(":memory:");
	sqlite.run("PRAGMA foreign_keys = ON");
	sqlite.run(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, nickname TEXT)`);
	sqlite.run(`CREATE TABLE sessions (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		secret_hash BLOB NOT NULL,
		created_at INTEGER NOT NULL,
		last_verified_at INTEGER NOT NULL,
		ip_address TEXT
	)`);

	const users = sqliteTable("users", {
		id: text("id").primaryKey(),
		email: text("email").notNull().unique(),
		nickname: text("nickname"),
	});
	const sessions = sqliteTable("sessions", {
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
		createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
		lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
		ipAddress: text("ip_address"),
	});

	return {
		adapter: DrizzleAdapter.sqlite({ db: drizzle({ client: sqlite }), tables: { sessions, users }, uniqueKeys: ["email"] }),
		countSessions: async () => (sqlite.query("SELECT COUNT(*) AS count FROM sessions").get() as { count: number }).count,
	};
});

function createUniqueKeyAdapter() {
	const sqlite = new Database(":memory:");
	sqlite.run("PRAGMA foreign_keys = ON");

	const users = sqliteTable(
		"users",
		{
			id: text("id").primaryKey(),
			username: text("username").notNull(),
			email: text("email").notNull().unique(),
			nickname: text("nickname").notNull(),
			tenant: text("tenant").notNull(),
			code: text("code").notNull(),
		},
		(t) => [uniqueIndex("users_username_idx").on(t.username), unique("users_tenant_code_idx").on(t.tenant, t.code)]
	);
	const sessions = sqliteTable("sessions", {
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
		createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
		lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
	});

	sqlite.run(`CREATE TABLE users (
		id TEXT PRIMARY KEY,
		username TEXT NOT NULL,
		email TEXT NOT NULL UNIQUE,
		nickname TEXT NOT NULL,
		tenant TEXT NOT NULL,
		code TEXT NOT NULL,
		UNIQUE (tenant, code)
	)`);
	sqlite.run("CREATE UNIQUE INDEX users_username_idx ON users (username)");
	sqlite.run(`CREATE TABLE sessions (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		secret_hash BLOB NOT NULL,
		created_at INTEGER NOT NULL,
		last_verified_at INTEGER NOT NULL
	)`);

	return DrizzleAdapter.sqlite({ db: drizzle({ client: sqlite }), tables: { sessions, users }, uniqueKeys: ["email", "username"] });
}

describe("DrizzleAdapter unique attribute detection", () => {
	const seed = {
		id: "user-1",
		attributes: { username: "alice", email: "a@b.c", nickname: "al", tenant: "t1", code: "c1" },
	};

	test("finds users by a .unique() column", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		expect(expectResult(await adapter.findUserByUniqueAttribute("email", "a@b.c")).id).toBe("user-1");
	});

	test("finds users by a single-column unique index", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		expect(expectResult(await adapter.findUserByUniqueAttribute("username", "alice")).id).toBe("user-1");
	});

	test("throws for a plain column that is not unique", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		// @ts-expect-error "nickname" is not a declared unique key, the runtime rejects it as well
		await expect(adapter.findUserByUniqueAttribute("nickname", "al")).rejects.toBeInstanceOf(AdapterError);
	});

	test("throws for columns that are only part of a composite unique key", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		// @ts-expect-error "code" is not a declared unique key
		await expect(adapter.findUserByUniqueAttribute("code", "c1")).rejects.toBeInstanceOf(AdapterError);
		// @ts-expect-error "tenant" is not a declared unique key
		await expect(adapter.findUserByUniqueAttribute("tenant", "t1")).rejects.toBeInstanceOf(AdapterError);
	});

	test("throws for the primary key", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		// @ts-expect-error the primary key is not an attribute, so the types already reject it
		await expect(adapter.findUserByUniqueAttribute("id", "user-1")).rejects.toBeInstanceOf(AdapterError);
	});
});

describe("DrizzleAdapter uniqueKeys", () => {
	function tables() {
		const users = sqliteTable("users", {
			id: text("id").primaryKey(),
			email: text("email").notNull().unique(),
			username: text("username").notNull().unique(),
			nickname: text("nickname"),
		});
		const sessions = sqliteTable("sessions", {
			id: text("id").primaryKey(),
			userId: text("user_id").notNull(),
			secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
			createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
			lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
		});
		return { users, sessions, db: drizzle({ client: new Database(":memory:") }) };
	}

	test("rejects a declared key that is not unique in the schema", () => {
		const { users, sessions, db } = tables();
		const create = () => DrizzleAdapter.sqlite({ db, tables: { sessions, users }, uniqueKeys: ["email", "nickname"] });
		expect(create).toThrow(/uniqueKeys "nickname"/);
		try {
			create();
		} catch (error) {
			expect((error as AdapterError).code).toBe("INVALID_OPTIONS");
		}
	});

	test("infers the unique columns from the table definition when uniqueKeys is omitted", async () => {
		const { users, sessions, db } = tables();
		db.$client.run("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, username TEXT NOT NULL UNIQUE, nickname TEXT)");
		const adapter = DrizzleAdapter.sqlite({ db, tables: { sessions, users } });
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", username: "alice" } });

		expect((await adapter.findUserByUniqueAttribute("email", "a@b.c"))?.id).toBe("user-1");
		expect((await adapter.findUserByUniqueAttribute("username", "alice"))?.id).toBe("user-1");
		const error = await adapter.findUserByUniqueAttribute("nickname", "x").catch((e: unknown) => e);
		expect((error as AdapterError).code).toBe("INVALID_UNIQUE_KEY");
	});

	test("rejects a lookup by a unique column that was not declared", async () => {
		const { users, sessions, db } = tables();
		const adapter = DrizzleAdapter.sqlite({ db, tables: { sessions, users }, uniqueKeys: ["email"] });

		// @ts-expect-error "username" is unique in the schema but not declared in uniqueKeys
		const error = await adapter.findUserByUniqueAttribute("username", "x").catch((e: unknown) => e);
		expect((error as AdapterError).code).toBe("INVALID_UNIQUE_KEY");
	});
});

describe("DrizzleAdapter sqlite", () => {
	test("rejects session and user tables with the same name", () => {
		const users = sqliteTable("shared", { id: text("id").primaryKey() });
		const sessions = sqliteTable("shared", {
			id: text("id").primaryKey(),
			userId: text("user_id").notNull(),
			secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
			createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
			lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
		});
		const db = drizzle({ client: new Database(":memory:") });

		const create = () => DrizzleAdapter.sqlite({ db, tables: { sessions, users }, uniqueKeys: [] });
		expect(create).toThrow(AdapterError);
		expect(create).toThrow(/must have distinct names/);
		try {
			create();
		} catch (error) {
			expect((error as AdapterError).code).toBe("INVALID_OPTIONS");
		}
	});

	test("returns null when the joined user is missing", async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE)`);
		sqlite.run(`CREATE TABLE orphan_sessions (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			secret_hash BLOB NOT NULL,
			created_at INTEGER NOT NULL,
			last_verified_at INTEGER NOT NULL
		)`);

		const users = sqliteTable("users", {
			id: text("id").primaryKey(),
			email: text("email").notNull().unique(),
		});
		const orphanSessions = sqliteTable("orphan_sessions", {
			id: text("id").primaryKey(),
			userId: text("user_id").notNull(),
			secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
			createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
			lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
		});

		const adapter = DrizzleAdapter.sqlite({ db: drizzle({ client: sqlite }), tables: { sessions: orphanSessions, users }, uniqueKeys: [] });
		await adapter.insertSession({
			id: "orphan",
			userId: "missing-user",
			secretHash: new Uint8Array(32).fill(1),
			createdAt: new Date("2026-01-01T00:00:00.000Z"),
			lastVerifiedAt: new Date("2026-01-01T00:00:00.000Z"),
			attributes: {},
		});
		expect(await adapter.findSessionWithUserById("orphan")).toBeNull();
	});

	test("rejects a text-typed secretHash column at construction", () => {
		const users = sqliteTable("users", {
			id: text("id").primaryKey(),
			email: text("email").notNull().unique(),
		});
		const badSessions = sqliteTable("sessions_bad", {
			id: text("id").primaryKey(),
			userId: text("user_id").notNull(),
			secretHash: text("secret_hash").notNull(),
			createdAt: integer("created_at", { mode: "number" }).notNull(),
			lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
		});
		const db = drizzle({ client: new Database(":memory:") });

		const create = () => DrizzleAdapter.sqlite({ db, tables: { sessions: badSessions as never, users }, uniqueKeys: [] });
		expect(create).toThrow(AdapterError);
		expect(create).toThrow(/"secretHash" must be a binary column/);
		expect(create).toThrow(/"createdAt" must map to a Date/);
		expect(create).not.toThrow(/"lastVerifiedAt"/);
	});
});
