import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Nyx } from "@nyx-auth/core";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { blob, integer, sqliteTable, text, unique, uniqueIndex } from "drizzle-orm/sqlite-core";
import { DrizzleAdapter } from "../src";

function expectResult<T>(result: T): NonNullable<T> {
	expect(result).not.toBeNull();
	return result as NonNullable<T>;
}

function createAdapter() {
	const sqlite = new Database(":memory:");
	sqlite.run("PRAGMA foreign_keys = ON");
	sqlite.run(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE)`);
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

	const adapter = DrizzleAdapter.sqlite({ db: drizzle({ client: sqlite }), tables: { sessions, users } });
	return { adapter, sqlite };
}

async function insertSession(adapter: DrizzleAdapter, id: string, userId: string, lastVerifiedAt: Date) {
	const result = await adapter.insertSession({
		id,
		userId,
		secretHash: new Uint8Array(32).fill(1),
		createdAt: lastVerifiedAt,
		lastVerifiedAt,
		attributes: { ipAddress: "1.2.3.4" },
	});
	return result;
}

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

		expect(expectResult(await adapter.findUserByUniqueId("email", "a@b.c")).id).toBe("user-1");
	});

	test("finds users by a single-column unique index", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		expect(expectResult(await adapter.findUserByUniqueId("username", "alice")).id).toBe("user-1");
	});

	test("throws for a plain column that is not unique", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		await expect(adapter.findUserByUniqueId("nickname", "al")).rejects.toThrow();
	});

	test("throws for columns that are only part of a composite unique key", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		await expect(adapter.findUserByUniqueId("code", "c1")).rejects.toThrow();
		await expect(adapter.findUserByUniqueId("tenant", "t1")).rejects.toThrow();
	});

	test("throws for the primary key", async () => {
		const adapter = createUniqueKeyAdapter();
		await adapter.insertUser(seed);

		// @ts-expect-error the primary key is not an attribute, so the types already reject it
		await expect(adapter.findUserByUniqueId("id", "user-1")).rejects.toThrow();
	});
});

describe("DrizzleAdapter sqlite lookups", () => {
	test("findUserByUniqueId returns the user matching a unique attribute", async () => {
		const { adapter } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

		const user = expectResult(await adapter.findUserByUniqueId("email", "a@b.c"));
		expect(user).toEqual({ id: "user-1", attributes: { email: "a@b.c" } });
	});

	test("findUserByUniqueId returns null when nothing matches", async () => {
		const { adapter } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

		expect(await adapter.findUserByUniqueId("email", "missing@b.c")).toBeNull();
	});

	test("findUserByUniqueId throws for a key that is not a column", async () => {
		const { adapter } = createAdapter();

		await expect(adapter.findUserByUniqueId("nope" as "email", "a@b.c")).rejects.toThrow();
	});

	test("findSessionsByUserId returns only that user's sessions", async () => {
		const { adapter } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
		await adapter.insertUser({ id: "user-2", attributes: { email: "d@e.f" } });
		const date = new Date("2026-01-01T00:00:00.000Z");
		await insertSession(adapter, "session-1", "user-1", date);
		await insertSession(adapter, "session-2", "user-1", date);
		await insertSession(adapter, "session-3", "user-2", date);

		const sessions = expectResult(await adapter.findSessionsByUserId("user-1"));
		expect(sessions.map((s) => s.id).sort()).toEqual(["session-1", "session-2"]);
	});

	test("findSessionsByUserId returns an empty array when the user has no sessions", async () => {
		const { adapter } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

		expect(await adapter.findSessionsByUserId("user-1")).toEqual([]);
	});
});

describe("DrizzleAdapter sqlite", () => {
	test("inserts a session and finds it joined with its user", async () => {
		const { adapter } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

		await insertSession(adapter, "session-1", "user-1", new Date("2026-01-01T00:00:00.000Z"));

		const found = await adapter.findSessionWithUserById("session-1");
		const { session, user: foundUser } = expectResult(found);
		expect(session.id).toBe("session-1");
		expect(session.userId).toBe("user-1");
		expect(session.secretHash).toBeInstanceOf(Uint8Array);
		expect(session.attributes.ipAddress).toBe("1.2.3.4");
		expect(foundUser.attributes.email).toBe("a@b.c");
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

	test("deleting a user cascades to its sessions", async () => {
		const { adapter, sqlite } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
		await insertSession(adapter, "s1", "user-1", new Date("2026-01-01T00:00:00.000Z"));
		await insertSession(adapter, "s2", "user-1", new Date("2026-01-01T00:00:00.000Z"));

		await adapter.deleteUserById("user-1");
		const remaining = sqlite.query("SELECT COUNT(*) AS count FROM sessions").get() as { count: number };
		expect(remaining.count).toBe(0);
		expect(await adapter.findSessionWithUserById("s1")).toBeNull();
	});

	test("performs user CRUD", async () => {
		const { adapter } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

		const found = expectResult(await adapter.findUserById("user-1"));
		expect(found.attributes.email).toBe("a@b.c");

		await adapter.updateUserbyId("user-1", { attributes: { email: "b@c.d" } });
		expect(expectResult(await adapter.findUserById("user-1")).attributes.email).toBe("b@c.d");

		await adapter.deleteUserById("user-1");
		expect(await adapter.findUserById("user-1")).toBeNull();
	});

	test("deletes sessions by id and by user", async () => {
		const { adapter } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
		await insertSession(adapter, "s1", "user-1", new Date("2026-01-01T00:00:00.000Z"));
		await insertSession(adapter, "s2", "user-1", new Date("2026-01-01T00:00:00.000Z"));

		expect(await adapter.deleteSessionById("user-1", "s1")).toBe(true);
		expect(await adapter.deleteSessionById("user-1", "s1")).toBe(false);
		expect(await adapter.deleteSessionsByUserId("user-1")).toBe(true);
		expect(await adapter.deleteSessionsByUserId("user-1")).toBe(false);
	});

	test("deleteSessionById does not delete a session of another user", async () => {
		const { adapter } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
		await adapter.insertUser({ id: "user-2", attributes: { email: "d@e.f" } });
		await insertSession(adapter, "s1", "user-1", new Date("2026-01-01T00:00:00.000Z"));

		expect(await adapter.deleteSessionById("user-2", "s1")).toBe(false);
		expect(await adapter.findSessionWithUserById("s1")).not.toBeNull();
	});

	test("deleteExpiredSessions removes only sessions at or before the cutoff", async () => {
		const { adapter } = createAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
		const cutoff = new Date("2026-01-01T00:10:00.000Z");
		await insertSession(adapter, "expired", "user-1", new Date("2026-01-01T00:00:00.000Z"));
		await insertSession(adapter, "boundary", "user-1", cutoff);
		await insertSession(adapter, "active", "user-1", new Date("2026-01-01T00:20:00.000Z"));

		expect(await adapter.deleteExpiredSessions(cutoff)).toBe(2);
		expect(await adapter.findSessionWithUserById("expired")).toBeNull();
		expect(await adapter.findSessionWithUserById("boundary")).toBeNull();
		expect(await adapter.findSessionWithUserById("active")).not.toBeNull();
	});

	test("round trips a session through Nyx", async () => {
		const { adapter } = createAdapter();
		const nyx = new Nyx({
			adapter,
			session: { mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }) },
			user: { mapUserAttributes: (attributes) => ({ email: attributes.email }) },
		});

		const createdUser = expectResult(await nyx.user.create({ email: "a@b.c" }));
		const { token, value } = expectResult(await nyx.session.create(createdUser.id, { ipAddress: "1.2.3.4" }));

		const { session, user } = expectResult(await nyx.session.validateToken(token));
		expect(session.id).toBe(value.id);
		expect(session.ipAddress).toBe("1.2.3.4");
		expect(user.email).toBe("a@b.c");
		expect("secretHash" in session).toBe(false);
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
