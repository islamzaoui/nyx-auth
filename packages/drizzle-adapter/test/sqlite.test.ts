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
		adapter: DrizzleAdapter.sqlite({ db: drizzle({ client: sqlite }), tables: { sessions, users } }),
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

	return DrizzleAdapter.sqlite({ db: drizzle({ client: sqlite }), tables: { sessions, users } });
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

		await expect(adapter.findUserByUniqueAttribute("nickname", "al")).rejects.toBeInstanceOf(AdapterError);
	});

	test("throws for columns that are only part of a composite unique key", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		await expect(adapter.findUserByUniqueAttribute("code", "c1")).rejects.toBeInstanceOf(AdapterError);
		await expect(adapter.findUserByUniqueAttribute("tenant", "t1")).rejects.toBeInstanceOf(AdapterError);
	});

	test("throws for the primary key", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		// @ts-expect-error the primary key is not an attribute, so the types already reject it
		await expect(adapter.findUserByUniqueAttribute("id", "user-1")).rejects.toBeInstanceOf(AdapterError);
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

		expect(() => DrizzleAdapter.sqlite({ db, tables: { sessions, users } })).toThrow(AdapterError);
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

		const adapter = DrizzleAdapter.sqlite({ db: drizzle({ client: sqlite }), tables: { sessions: orphanSessions, users } });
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

	test("treats a text-typed secretHash column as an invalid session", async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE)`);
		sqlite.run(`CREATE TABLE sessions_bad (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			secret_hash TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			last_verified_at INTEGER NOT NULL
		)`);
		sqlite.run(`INSERT INTO users VALUES ('user-1', 'a@b.c')`);
		sqlite.run(`INSERT INTO sessions_bad VALUES ('session-1', 'user-1', 'c2VjcmV0', 0, 0)`);

		const users = sqliteTable("users", {
			id: text("id").primaryKey(),
			email: text("email").notNull().unique(),
		});
		const badSessions = sqliteTable("sessions_bad", {
			id: text("id").primaryKey(),
			userId: text("user_id").notNull(),
			secretHash: text("secret_hash").notNull(),
			createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
			lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
		});

		const adapter = new DrizzleAdapter({
			dialect: "sqlite",
			db: drizzle({ client: sqlite }),
			tables: { sessions: badSessions as never, users: users as never },
		} as never);

		const result = await adapter.findSessionWithUserById("session-1");
		expect(result).toBeNull();
	});
});
