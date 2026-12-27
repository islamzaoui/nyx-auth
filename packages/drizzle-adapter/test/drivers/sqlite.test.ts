import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { blob, integer, primaryKey, type SQLiteAsyncDatabase, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";

import { sqliteAdapter } from "../../src/sqlite";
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

function accountsTable(name: string) {
	return sqliteTable(
		name,
		{
			provider: text("provider", { enum: ["google", "github"] }).notNull(),
			providerAccountId: text("provider_account_id").notNull(),
			userId: text("user_id").notNull(),
			label: text("label"),
		},
		(t) => [primaryKey({ columns: [t.provider, t.providerAccountId] }), unique().on(t.userId, t.label)]
	);
}

const accounts = accountsTable("accounts");
const organizations = sqliteTable("organizations", {
	id: text("id")
		.primaryKey()
		.$default(() => crypto.randomUUID()),
	name: text("name").notNull(),
	createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
const members = sqliteTable(
	"members",
	{
		organizationId: text("organization_id").notNull(),
		userId: text("user_id").notNull(),
		role: text("role").notNull(),
		visits: integer("visits").notNull().default(0),
	},
	(t) => [primaryKey({ columns: [t.organizationId, t.userId] })]
);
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

async function open(connect: (client: Database) => SQLiteAsyncDatabase<any, any, any>): Promise<TestDatabase> {
	const client = new Database(":memory:");
	client.run("PRAGMA foreign_keys = ON");
	client.run("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, role TEXT NOT NULL DEFAULT 'member')");
	client.run(`CREATE TABLE accounts (
		provider TEXT NOT NULL,
		provider_account_id TEXT NOT NULL,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		label TEXT,
		PRIMARY KEY (provider, provider_account_id),
		UNIQUE (user_id, label)
	)`);
	client.run(createSessionsSql("sessions", { userId: "REFERENCES users(id) ON DELETE CASCADE" }));
	client.run(createSessionsSql("restrict_sessions", { userId: "REFERENCES users(id)" }));
	client.run(createSessionsSql("orphan_sessions"));
	client.run(createSessionsSql("text_hash_sessions", { hash: "TEXT" }));

	client.run("CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL)");
	client.run(`CREATE TABLE members (
		organization_id TEXT NOT NULL,
		user_id TEXT NOT NULL,
		role TEXT NOT NULL,
		visits INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (organization_id, user_id),
		FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
	)`);

	const db = connect(client);
	return {
		adapter: sqliteAdapter({ db, tables: { sessions, users, accounts, organizations, members } }),
		restrictAdapter: sqliteAdapter({ db, tables: { sessions: restrictSessions, users, accounts } }),
		orphanAdapter: sqliteAdapter({ db, tables: { sessions: orphanSessions, users, accounts } }),
		// @ts-expect-error -- a text secretHash column is the misconfiguration under test
		textHashAdapter: sqliteAdapter({ db, tables: { sessions: textHashSessions, users, accounts } }),
		missingAdapter: sqliteAdapter({
			db,
			tables: { sessions: sessionsTable("missing_sessions"), users: usersTable("missing_users"), accounts: accountsTable("missing_accounts") },
		}),
		async reset() {
			for (const table of [members, organizations, accounts, sessions, restrictSessions, orphanSessions, textHashSessions, users])
				await db.delete(table).run();
		},
		async close() {
			client.close();
		},
	};
}

testDriver("bun:sqlite", () => open((client) => drizzle({ client })));
testDriver("Cloudflare D1", () => open((client) => drizzleD1(fakeD1(client))));

/** Has the limits of D1: no transactions, and at most 100 parameters. */
function fakeD1(client: Database): Parameters<typeof drizzleD1>[0] {
	const prepare = (sql: string, params: never[] = []) => {
		const run = async <Result>(query: (statement: ReturnType<Database["query"]>) => Result) => {
			await Bun.sleep(0);
			if (/^\s*(begin|commit|rollback|savepoint)/i.test(sql)) throw new Error("D1_ERROR: use state.storage.transaction() instead of BEGIN");
			if (params.length > 100) throw new Error("D1_ERROR: too many SQL variables");
			return query(client.query(sql));
		};
		return {
			bind: (...params: never[]) => prepare(sql, params),
			all: () => run((statement) => ({ results: statement.all(...params) })),
			raw: () => run((statement) => statement.values(...params)),
			first: () => run((statement) => statement.get(...params)),
			run: () => run((statement) => statement.run(...params)),
		};
	};
	return { prepare } as never;
}

describe("bun:sqlite transactions", () => {
	function setup() {
		const client = new Database(":memory:");
		client.run("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, role TEXT NOT NULL DEFAULT 'member')");
		client.run("CREATE TABLE log (id INTEGER PRIMARY KEY, token TEXT NOT NULL DEFAULT (hex(randomblob(8))))");
		const db = drizzle({ client });
		const log = sqliteTable("log", { id: integer().primaryKey(), token: text().notNull().default(sql`(hex(randomblob(8)))`) });
		return { db, log, ...sqliteAdapter({ db, tables: { sessions, users, log } }) };
	}
	const usersSchema = { columns: ["id"] };

	test("do not include the application's own queries", async () => {
		const { db, transaction, tables } = setup();

		const failing = transaction?.(async (tx) => {
			await tx.users.insert({ id: "undone", email: "a@b.c" });
			// Not seen by others before it is saved
			expect(await tables.users.count()).toBe(0);
			db.insert(users).values({ id: "kept", email: "b@b.c" }).run();
			db.transaction((own) => own.insert(users).values({ id: "kept too", email: "c@b.c" }).run());
			expect(await tx.users.count()).toBe(3);
			throw new Error("undo");
		});

		await expect(failing).rejects.toThrow("undo");
		expect(await tables.users.find(usersSchema)).toEqual([{ id: "kept" }, { id: "kept too" }]);
	});

	test("run again when a concurrent change conflicts", async () => {
		const { db, transaction, tables } = setup();
		let attempts = 0;

		await transaction?.(async (tx) => {
			attempts++;
			const { id } = await tx.users.insert({ id: `u${attempts}`, email: `${attempts}@b.c` });
			if (attempts === 1) db.insert(users).values({ id, email: "other@b.c" }).run();
		});

		expect(attempts).toBe(2);
		expect(await tables.users.find(usersSchema)).toEqual([{ id: "u1" }, { id: "u2" }]);
	});

	test("save the values that the database generated for the callback", async () => {
		const { transaction, tables } = setup();

		const rows = await transaction?.(async (tx) => {
			const first = await tx.log.insert({});
			await tx.log.insertMany([{}, {}]);
			const others = await tx.log.find({ columns: ["id", "token"], offset: 1 });
			return [first, ...others];
		});

		expect(rows).toHaveLength(3);
		expect(await tables.log.find({ columns: ["id", "token"] })).toEqual(rows ?? []);
	});
});
