import { describe, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { AdapterError } from "@nyx-auth/core";
import { bytea, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { DrizzleAdapter } from "../src";
import { runAdapterConformance } from "./conformance";

const users = pgTable("users", {
	id: text("id").primaryKey(),
	email: text("email").notNull().unique(),
	nickname: text("nickname"),
});

const sessions = pgTable("sessions", {
	id: text("id").primaryKey(),
	userId: text("user_id")
		.notNull()
		.references(() => users.id, { onDelete: "cascade" }),
	secretHash: bytea("secret_hash").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
	lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true, mode: "date" }).notNull(),
	ipAddress: text("ip_address"),
});

// PGlite runs PostgreSQL in-process (WASM). Booting it is slow, so one instance is
// shared and its tables are emptied before each test.
let shared: Promise<PGlite> | undefined;

function sharedClient(): Promise<PGlite> {
	shared ??= (async () => {
		const client = new PGlite();
		await client.exec(`
			CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, nickname TEXT);
			CREATE TABLE sessions (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				secret_hash BYTEA NOT NULL,
				created_at TIMESTAMPTZ NOT NULL,
				last_verified_at TIMESTAMPTZ NOT NULL,
				ip_address TEXT
			);
			CREATE TABLE unique_users (
				id TEXT PRIMARY KEY,
				username TEXT NOT NULL,
				email TEXT NOT NULL UNIQUE,
				nickname TEXT NOT NULL,
				tenant TEXT NOT NULL,
				code TEXT NOT NULL,
				CONSTRAINT unique_users_tenant_code_key UNIQUE (tenant, code)
			);
			CREATE UNIQUE INDEX unique_users_username_idx ON unique_users (username);
		`);
		return client;
	})();
	return shared;
}

async function freshClient(): Promise<PGlite> {
	const client = await sharedClient();
	await client.exec("TRUNCATE sessions, users, unique_users CASCADE");
	return client;
}

runAdapterConformance("postgres", async () => {
	const client = await freshClient();
	return {
		adapter: DrizzleAdapter.postgres({ db: drizzle({ client }), tables: { sessions, users }, uniqueKeys: ["email"] }),
		countSessions: async () => {
			const { rows } = await client.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM sessions");
			return rows[0]?.count ?? 0;
		},
	};
});

describe("DrizzleAdapter postgres unique attribute detection", () => {
	const uniqueUsers = pgTable(
		"unique_users",
		{
			id: text("id").primaryKey(),
			username: text("username").notNull(),
			email: text("email").notNull().unique(),
			nickname: text("nickname").notNull(),
			tenant: text("tenant").notNull(),
			code: text("code").notNull(),
		},
		(t) => [uniqueIndex("unique_users_username_idx").on(t.username), unique("unique_users_tenant_code_key").on(t.tenant, t.code)]
	);

	async function createAdapter() {
		const client = await freshClient();
		const adapter = DrizzleAdapter.postgres({ db: drizzle({ client }), tables: { sessions, users: uniqueUsers }, uniqueKeys: ["email", "username"] });
		await adapter.insertUser({
			id: "user-1",
			attributes: { username: "alice", email: "a@b.c", nickname: "al", tenant: "t1", code: "c1" },
		});
		return adapter;
	}

	test("finds users by a .unique() column and a single-column unique index", async () => {
		const adapter = await createAdapter();

		expect((await adapter.findUserByUniqueAttribute("email", "a@b.c"))?.id).toBe("user-1");
		expect((await adapter.findUserByUniqueAttribute("username", "alice"))?.id).toBe("user-1");
	});

	test("compares case-sensitively", async () => {
		const adapter = await createAdapter();

		expect(await adapter.findUserByUniqueAttribute("username", "Alice")).toBeNull();
	});

	test("throws for non-unique and composite-unique columns", async () => {
		const adapter = await createAdapter();

		for (const key of ["nickname", "tenant", "code"] as const) {
			// @ts-expect-error the types only accept declared unique keys; this checks the runtime guard too
			await expect(adapter.findUserByUniqueAttribute(key, "x")).rejects.toBeInstanceOf(AdapterError);
		}
	});
});
