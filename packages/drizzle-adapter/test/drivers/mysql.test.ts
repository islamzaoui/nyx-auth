import { describe, expect, test } from "bun:test";

import { blob, mysqlTable, text, timestamp, varchar } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2";

import { DrizzleAdapter } from "../../src";
import { affectedRows } from "../../src/drivers/mysql";
import type { TestDatabase } from "./contract";
import { testDriver } from "./contract";

// MySQL has no embedded build, so its tests need a server and are skipped without
// one. They only touch a temporary database, which the user must be able to create.
const url = process.env.TEST_MYSQL_URL;
if (!url && process.env.CI) throw new Error("TEST_MYSQL_URL must be set in CI");

function usersTable(name: string) {
	return mysqlTable(name, {
		id: varchar("id", { length: 255 }).primaryKey(),
		email: varchar("email", { length: 255 }).notNull().unique(),
		name: text("name"),
		role: varchar("role", { length: 255 }).notNull().default("member"),
	});
}

const baseColumns = {
	id: varchar("id", { length: 255 }).primaryKey(),
	userId: varchar("user_id", { length: 255 }).notNull(),
	createdAt: timestamp("created_at", { fsp: 3 }).notNull(),
	lastVerifiedAt: timestamp("last_verified_at", { fsp: 3 }).notNull(),
	ipAddress: text("ip_address"),
};

function sessionsTable(name: string) {
	return mysqlTable(name, { ...baseColumns, secretHash: blob("secret_hash", { mode: "buffer" }).notNull() });
}

const users = usersTable("users");
const sessions = sessionsTable("sessions");
const restrictSessions = sessionsTable("restrict_sessions");
const orphanSessions = sessionsTable("orphan_sessions");
const textHashSessions = mysqlTable("text_hash_sessions", { ...baseColumns, secretHash: text("secret_hash").notNull() });

function createSessionsSql(name: string, options: { hash?: string; foreignKey?: string } = {}) {
	// MySQL before 9.0 ignores foreign keys declared inline on the column
	return `CREATE TABLE ${name} (
		id VARCHAR(255) PRIMARY KEY,
		user_id VARCHAR(255) NOT NULL,
		secret_hash ${options.hash ?? "BLOB"} NOT NULL,
		created_at TIMESTAMP(3) NOT NULL,
		last_verified_at TIMESTAMP(3) NOT NULL,
		ip_address TEXT
		${options.foreignKey ? `, FOREIGN KEY (user_id) ${options.foreignKey}` : ""}
	)`;
}

async function open(): Promise<TestDatabase> {
	const database = `nyx_auth_test_${crypto.randomUUID().replaceAll("-", "")}`;
	const admin = createPool({ uri: url, connectionLimit: 1 }).promise();
	await admin.query(`CREATE DATABASE ${database}`);

	// Drizzle reads `config` from the client, which only mysql2's callback pool exposes
	const pool = createPool({ uri: url, database });
	const client = pool.promise();
	await client.query(`CREATE TABLE users (
		id VARCHAR(255) PRIMARY KEY,
		email VARCHAR(255) NOT NULL UNIQUE,
		name TEXT,
		role VARCHAR(255) NOT NULL DEFAULT 'member'
	)`);
	await client.query(createSessionsSql("sessions", { foreignKey: "REFERENCES users(id) ON DELETE CASCADE" }));
	await client.query(createSessionsSql("restrict_sessions", { foreignKey: "REFERENCES users(id)" }));
	await client.query(createSessionsSql("orphan_sessions"));
	await client.query(createSessionsSql("text_hash_sessions", { hash: "TEXT" }));

	const db = drizzle({ client: pool });
	return {
		adapter: DrizzleAdapter.mysql({ db, tables: { sessions, users } }),
		restrictAdapter: DrizzleAdapter.mysql({ db, tables: { sessions: restrictSessions, users } }),
		orphanAdapter: DrizzleAdapter.mysql({ db, tables: { sessions: orphanSessions, users } }),
		// @ts-expect-error -- a text secretHash column is the misconfiguration under test
		textHashAdapter: DrizzleAdapter.mysql({ db, tables: { sessions: textHashSessions, users } }),
		missingAdapter: DrizzleAdapter.mysql({ db, tables: { sessions: sessionsTable("missing_sessions"), users: usersTable("missing_users") } }),
		async reset() {
			for (const table of [sessions, restrictSessions, orphanSessions, textHashSessions, users]) await db.delete(table);
		},
		async close() {
			await client.end();
			await admin.query(`DROP DATABASE ${database}`);
			await admin.end();
		},
	};
}

testDriver("mysql", open, { skip: !url });

describe("affectedRows", () => {
	test("normalizes mysql2 tuple results", () => {
		expect(affectedRows([{ affectedRows: 3 }, []])).toBe(3);
	});

	test("normalizes object results", () => {
		expect(affectedRows({ affectedRows: 2 })).toBe(2);
		expect(affectedRows({ rowsAffected: 4 })).toBe(4);
	});

	test("returns 0 for empty results", () => {
		expect(affectedRows({})).toBe(0);
		expect(affectedRows([])).toBe(0);
	});
});
