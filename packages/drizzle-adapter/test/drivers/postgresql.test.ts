import { expect, test } from "bun:test";

import { PGlite } from "@electric-sql/pglite";
import { bytea, pgSchema, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";

import { DrizzleAdapter } from "../../src";
import type { TestDatabase } from "./contract";
import { testDriver } from "./contract";

function usersTable(name: string) {
	return pgTable(name, {
		id: text("id").primaryKey(),
		email: text("email").notNull().unique(),
		name: text("name"),
		role: text("role").notNull().default("member"),
	});
}

const baseColumns = {
	id: text("id").primaryKey(),
	userId: text("user_id").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
	lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }).notNull(),
	ipAddress: text("ip_address"),
};

function sessionsTable(name: string) {
	return pgTable(name, { ...baseColumns, secretHash: bytea("secret_hash").notNull() });
}

const users = usersTable("users");
const sessions = sessionsTable("sessions");
const restrictSessions = sessionsTable("restrict_sessions");
const orphanSessions = sessionsTable("orphan_sessions");
const textHashSessions = pgTable("text_hash_sessions", { ...baseColumns, secretHash: text("secret_hash").notNull() });

function createSessionsSql(name: string, options: { hash?: string; userId?: string } = {}) {
	return `CREATE TABLE ${name} (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL ${options.userId ?? ""},
		secret_hash ${options.hash ?? "BYTEA"} NOT NULL,
		created_at TIMESTAMPTZ NOT NULL,
		last_verified_at TIMESTAMPTZ NOT NULL,
		ip_address TEXT
	);`;
}

async function open(): Promise<TestDatabase> {
	const client = await PGlite.create();
	await client.exec(`
		CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, role TEXT NOT NULL DEFAULT 'member');
		${createSessionsSql("sessions", { userId: "REFERENCES users(id) ON DELETE CASCADE" })}
		${createSessionsSql("restrict_sessions", { userId: "REFERENCES users(id)" })}
		${createSessionsSql("orphan_sessions")}
		${createSessionsSql("text_hash_sessions", { hash: "TEXT" })}
	`);

	const db = drizzle({ client });
	return {
		adapter: DrizzleAdapter.postgres({ db, tables: { sessions, users } }),
		restrictAdapter: DrizzleAdapter.postgres({ db, tables: { sessions: restrictSessions, users } }),
		orphanAdapter: DrizzleAdapter.postgres({ db, tables: { sessions: orphanSessions, users } }),
		// @ts-expect-error -- a text secretHash column is the misconfiguration under test
		textHashAdapter: DrizzleAdapter.postgres({ db, tables: { sessions: textHashSessions, users } }),
		missingAdapter: DrizzleAdapter.postgres({ db, tables: { sessions: sessionsTable("missing_sessions"), users: usersTable("missing_users") } }),
		async reset() {
			for (const table of [sessions, restrictSessions, orphanSessions, textHashSessions, users]) await db.delete(table);
		},
		async close() {
			await client.close();
		},
	};
}

testDriver("postgresql", open);

test("postgresql driver joins same-named tables in different schemas", async () => {
	const users = pgSchema("a").table("entries", { id: text("id").primaryKey() });
	const sessions = pgSchema("b").table("entries", { ...baseColumns, secretHash: bytea("secret_hash").notNull() });
	const client = await PGlite.create();
	await client.exec(`CREATE SCHEMA a; CREATE SCHEMA b; CREATE TABLE a.entries (id TEXT PRIMARY KEY); ${createSessionsSql("b.entries")}`);
	const adapter = DrizzleAdapter.postgres({ db: drizzle({ client }), tables: { sessions, users } });

	const now = new Date();
	await adapter.insertUser({ id: "u1", attributes: {} });
	await adapter.insertSession({ id: "s1", userId: "u1", secretHash: new Uint8Array(32), createdAt: now, lastVerifiedAt: now, attributes: {} });

	expect(await adapter.findSessionWithUserById("s1")).toMatchObject({ session: { id: "s1", userId: "u1" }, user: { id: "u1" } });
	expect(await adapter.deleteSessionById("s1")).toBe(true);
	await client.close();
});
