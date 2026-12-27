import { describe, expect, test } from "bun:test";
import { SQL } from "bun";

import { sql } from "drizzle-orm";
import { drizzle as drizzleBun } from "drizzle-orm/bun-sql/mysql";
import { blob, int, type MySqlAsyncDatabase, mysqlTable, primaryKey, text, timestamp, unique, varchar } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2";
import { affectedRows } from "../../src/drivers/mysql";
import { mysqlAdapter } from "../../src/mysql";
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

function accountsTable(name: string) {
	return mysqlTable(
		name,
		{
			provider: varchar("provider", { length: 255, enum: ["google", "github"] }).notNull(),
			providerAccountId: varchar("provider_account_id", { length: 255 }).notNull(),
			userId: varchar("user_id", { length: 255 }).notNull(),
			label: varchar("label", { length: 255 }),
		},
		(t) => [primaryKey({ columns: [t.provider, t.providerAccountId] }), unique().on(t.userId, t.label)]
	);
}

const accounts = accountsTable("accounts");
const organizations = mysqlTable("organizations", {
	id: varchar("id", { length: 255 })
		.primaryKey()
		.$default(() => crypto.randomUUID()),
	name: varchar("name", { length: 255 }).notNull(),
	createdAt: timestamp("created_at", { fsp: 3 }).notNull(),
});
const members = mysqlTable(
	"members",
	{
		organizationId: varchar("organization_id", { length: 255 }).notNull(),
		userId: varchar("user_id", { length: 255 }).notNull(),
		role: varchar("role", { length: 255 }).notNull(),
		visits: int("visits").notNull().default(0),
	},
	(t) => [primaryKey({ columns: [t.organizationId, t.userId] })]
);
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

interface Connection {
	db: MySqlAsyncDatabase<any, any>;
	close(): Promise<void>;
}

/** @param connect - Connects the driver under test to the database with that name. */
async function open(connect: (database: string) => Connection): Promise<TestDatabase> {
	const database = `nyx_auth_test_${crypto.randomUUID().replaceAll("-", "")}`;
	const admin = createPool({ uri: url, connectionLimit: 1 }).promise();
	await admin.query(`CREATE DATABASE ${database}`);

	const client = createPool({ uri: url, database }).promise();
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

	await client.query(`CREATE TABLE accounts (
		provider VARCHAR(255) NOT NULL,
		provider_account_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		label VARCHAR(255),
		PRIMARY KEY (provider, provider_account_id),
		UNIQUE (user_id, label),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	)`);

	await client.query("CREATE TABLE organizations (id VARCHAR(255) PRIMARY KEY, name VARCHAR(255) NOT NULL, created_at TIMESTAMP(3) NOT NULL)");
	await client.query(`CREATE TABLE members (
		organization_id VARCHAR(255) NOT NULL,
		user_id VARCHAR(255) NOT NULL,
		role VARCHAR(255) NOT NULL,
		visits INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (organization_id, user_id),
		FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
	)`);

	await client.end();

	const { db, close } = connect(database);
	return {
		adapter: mysqlAdapter({ db, tables: { sessions, users, accounts, organizations, members } }),
		restrictAdapter: mysqlAdapter({ db, tables: { sessions: restrictSessions, users, accounts } }),
		orphanAdapter: mysqlAdapter({ db, tables: { sessions: orphanSessions, users, accounts } }),
		// @ts-expect-error -- a text secretHash column is the misconfiguration under test
		textHashAdapter: mysqlAdapter({ db, tables: { sessions: textHashSessions, users, accounts } }),
		missingAdapter: mysqlAdapter({
			db,
			tables: { sessions: sessionsTable("missing_sessions"), users: usersTable("missing_users"), accounts: accountsTable("missing_accounts") },
		}),
		async reset() {
			for (const table of [members, organizations, accounts, sessions, restrictSessions, orphanSessions, textHashSessions, users])
				await db.delete(table);
		},
		async close() {
			await close();
			await admin.query(`DROP DATABASE ${database}`);
			await admin.end();
		},
	};
}

function connectMysql2(database: string): Connection {
	// Drizzle reads `config` from the client, which only mysql2's callback pool exposes
	const pool = createPool({ uri: url, database });
	return { db: drizzle({ client: pool }), close: () => pool.promise().end() };
}

function connectBun(database: string): Connection {
	const location = new URL(url ?? "");
	location.pathname = database;
	const client = new SQL(location.href);
	return { db: drizzleBun({ client }), close: () => client.close() };
}

testDriver("mysql2", () => open(connectMysql2), { skip: !url });
testDriver("Bun MySQL", () => open(connectBun), { skip: !url });

describe.skipIf(!url)("mysql generated values", () => {
	test("insert returns the row, whatever generates its key", async () => {
		const database = `nyx_auth_test_${crypto.randomUUID().replaceAll("-", "")}`;
		const admin = createPool({ uri: url, connectionLimit: 1 }).promise();
		await admin.query(`CREATE DATABASE ${database}`);
		const pool = createPool({ uri: url, database });
		await pool.promise().query("CREATE TABLE uuids (id VARCHAR(255) PRIMARY KEY DEFAULT (uuid()), name TEXT)");
		await pool.promise().query("CREATE TABLE numbers (id INT AUTO_INCREMENT PRIMARY KEY, name TEXT)");
		await pool.promise().query("CREATE TABLE keyless (name VARCHAR(255), role VARCHAR(255) DEFAULT 'member')");

		const uuids = mysqlTable("uuids", { id: varchar({ length: 255 }).primaryKey().default(sql`(uuid())`), name: text() });
		const numbers = mysqlTable("numbers", { id: int().autoincrement().primaryKey(), name: text() });
		const keyless = mysqlTable("keyless", { name: varchar({ length: 255 }), role: varchar({ length: 255 }).default("member") });
		const { tables } = mysqlAdapter({ db: drizzle({ client: pool }), tables: { sessions, users, uuids, numbers, keyless } });

		await tables.uuids.insert({ name: "other" });
		expect(await tables.uuids.insert({ name: "a" })).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: "a" });
		expect(await tables.numbers.insert({ name: "a" })).toEqual({ id: 1, name: "a" });
		expect(await tables.numbers.insert({ name: "b" })).toEqual({ id: 2, name: "b" });
		expect(await tables.keyless.insert({ name: "a" })).toEqual({ name: "a", role: "member" });

		await pool.promise().end();
		await admin.query(`DROP DATABASE ${database}`);
		await admin.end();
	});
});

describe("affectedRows", () => {
	test("normalizes mysql2 tuple results", () => {
		expect(affectedRows([{ affectedRows: 3 }, []])).toBe(3);
	});

	test("normalizes object results", () => {
		expect(affectedRows({ affectedRows: 2 })).toBe(2);
		expect(affectedRows({ rowsAffected: 4 })).toBe(4);
	});

	test("normalizes the arrays of Bun, which have the count as a property", () => {
		expect(affectedRows(Object.assign([], { affectedRows: 3 }))).toBe(3);
	});

	test("returns 0 for empty results", () => {
		expect(affectedRows({})).toBe(0);
		expect(affectedRows([])).toBe(0);
	});
});
