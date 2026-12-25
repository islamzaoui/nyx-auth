import { Database } from "bun:sqlite";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { blob, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { DrizzleAdapter } from "../../src";
import type { TestDatabase } from "./contract";
import { testDriver } from "./contract";

function usersTable(name: string) {
	return sqliteTable(name, {
		id: text("id").primaryKey(),
		email: text("email").notNull().unique(),
		name: text("name"),
		role: text("role").notNull().default("member"),
	});
}

const baseColumns = {
	id: text("id").primaryKey(),
	userId: text("user_id").notNull(),
	createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
	lastVerifiedAt: integer("last_verified_at", { mode: "timestamp_ms" }).notNull(),
	ipAddress: text("ip_address"),
};

function sessionsTable(name: string) {
	return sqliteTable(name, { ...baseColumns, secretHash: blob("secret_hash", { mode: "buffer" }).notNull() });
}

const users = usersTable("users");
const sessions = sessionsTable("sessions");
const restrictSessions = sessionsTable("restrict_sessions");
const orphanSessions = sessionsTable("orphan_sessions");
const textHashSessions = sqliteTable("text_hash_sessions", { ...baseColumns, secretHash: text("secret_hash").notNull() });

function createSessionsSql(name: string, options: { hash?: string; userId?: string } = {}) {
	return `CREATE TABLE ${name} (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL ${options.userId ?? ""},
		secret_hash ${options.hash ?? "BLOB"} NOT NULL,
		created_at INTEGER NOT NULL,
		last_verified_at INTEGER NOT NULL,
		ip_address TEXT
	)`;
}

async function open(): Promise<TestDatabase> {
	const client = new Database(":memory:");
	client.run("PRAGMA foreign_keys = ON");
	client.run("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, role TEXT NOT NULL DEFAULT 'member')");
	client.run(createSessionsSql("sessions", { userId: "REFERENCES users(id) ON DELETE CASCADE" }));
	client.run(createSessionsSql("restrict_sessions", { userId: "REFERENCES users(id)" }));
	client.run(createSessionsSql("orphan_sessions"));
	client.run(createSessionsSql("text_hash_sessions", { hash: "TEXT" }));

	const db = drizzle({ client });
	return {
		adapter: DrizzleAdapter.sqlite({ db, tables: { sessions, users } }),
		restrictAdapter: DrizzleAdapter.sqlite({ db, tables: { sessions: restrictSessions, users } }),
		orphanAdapter: DrizzleAdapter.sqlite({ db, tables: { sessions: orphanSessions, users } }),
		// @ts-expect-error -- a text secretHash column is the misconfiguration under test
		textHashAdapter: DrizzleAdapter.sqlite({ db, tables: { sessions: textHashSessions, users } }),
		missingAdapter: DrizzleAdapter.sqlite({ db, tables: { sessions: sessionsTable("missing_sessions"), users: usersTable("missing_users") } }),
		async reset() {
			for (const table of [sessions, restrictSessions, orphanSessions, textHashSessions, users]) db.delete(table).run();
		},
		async close() {
			client.close();
		},
	};
}

testDriver("sqlite", open);
