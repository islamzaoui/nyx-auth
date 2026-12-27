import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { d1Codecs, drizzle as drizzleD1 } from "drizzle-orm/d1";
import { blob, integer, primaryKey, type SQLiteAsyncDatabase, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";
import { drizzle as drizzleProxy } from "drizzle-orm/sqlite-proxy";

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
testDriver("sqlite-proxy", () => open((client) => drizzleProxy(statelessProxy(client), { codecs: d1Codecs })));

/** Like an HTTP proxy, may run each query on another connection, so a transaction can't span several. */
function statelessProxy(client: Database): Parameters<typeof drizzleProxy>[0] {
	const prepare = async (sql: string) => {
		await Bun.sleep(0);
		if (/^\s*(begin|commit|rollback|savepoint)/i.test(sql)) throw new Error("Transactions can't span several requests");
		return client.query<Record<string, unknown>, never[]>(sql);
	};
	const all = async (sql: string, params: unknown[], mode?: string): Promise<any[]> => {
		const statement = await prepare(sql);
		return mode === "object" ? statement.all(...(params as never[])) : statement.values(...(params as never[]));
	};
	return {
		all,
		get: async (sql: string, params: unknown[], mode?: string) => (await all(sql, params, mode))[0],
		run: async (sql: string, params: unknown[]) => (await prepare(sql)).run(...(params as never[])),
	};
}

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

	test("keep the order of changes, whatever inserts are merged", async () => {
		const { transaction, tables } = setup();
		const user = (id: string, email = `${id}@b.c`) => ({ id, email });
		const all = { columns: ["id", "email", "name"], orderBy: [{ column: "id", direction: "asc" }] } as const;

		const seen = await transaction?.(async (tx) => {
			for (const id of ["a", "b", "c", "d", "e"]) await tx.users.insert(user(id));
			await tx.log.insert({ token: "between" });
			await tx.users.update({ column: "id", operator: "eq", value: "a" }, { email: "moved@b.c" });
			// Takes the email that was just freed, so it can't be merged with the inserts before the update
			await tx.users.insert(user("f", "a@b.c"));
			await tx.users.delete({ column: "id", operator: "eq", value: "b" });
			await tx.users.insertMany([user("b", "again@b.c"), user("g")]);
			await tx.users.insert({ ...user("h"), name: "Ada" });
			// A failed query leaves the others as they are
			await expect(tx.users.insert(user("a"))).rejects.toThrow();
			return tx.users.find(all);
		});

		expect(seen?.map(({ id, email }) => `${id} ${email}`)).toEqual([
			"a moved@b.c",
			"b again@b.c",
			"c c@b.c",
			"d d@b.c",
			"e e@b.c",
			"f a@b.c",
			"g g@b.c",
			"h h@b.c",
		]);
		expect(await tables.users.find(all)).toEqual(seen ?? []);
		expect(await tables.log.count()).toBe(1);
	});

	test("repeat inserts in a few statements, not one each", async () => {
		const { db, transaction, tables } = setup();
		const session: { prepareQuery(...args: unknown[]): unknown } = Reflect.get(db, "session");
		const prepareQuery = spyOn(session, "prepareQuery");

		await transaction?.(async (tx) => {
			for (let i = 0; i < 256; i++) await tx.users.insert({ id: `u${i}`, email: `${i}@b.c` });
		});

		expect(await tables.users.count()).toBe(256);
		// One to run each insert, one to repeat it, and one for the count. Repeating without merging would build 256 * 255 / 2
		expect(prepareQuery.mock.calls.length).toBeLessThanOrEqual(2 * 256 + 1);
	});

	test("count the rows that match, not those of triggers and cascades", async () => {
		const { db } = setup();
		const client = db.$client;
		client.run("PRAGMA foreign_keys = ON");
		client.run("CREATE TABLE parents (id TEXT PRIMARY KEY, name TEXT)");
		client.run("CREATE TABLE children (id INTEGER PRIMARY KEY, parent TEXT REFERENCES parents (id) ON DELETE CASCADE)");
		client.run("CREATE TRIGGER renamed AFTER UPDATE ON parents BEGIN INSERT INTO children (parent) VALUES (new.id); END");
		const parents = sqliteTable("parents", { id: text().primaryKey(), name: text() });
		const adapter = sqliteAdapter({ db, tables: { sessions, users, parents } });
		await adapter.tables.parents.insertMany([{ id: "a" }, { id: "b" }]);

		const byId = (id: string) => ({ column: "id", operator: "eq", value: id }) as const;
		const change = async ({ parents }: typeof adapter.tables) => [
			await parents.update({ or: [byId("a"), byId("b")] }, { name: "Ada" }),
			await parents.update(byId("a"), { name: "Ada" }),
			await parents.delete(byId("a")),
			await parents.delete(byId("a")),
		];

		// Repeated in the transaction, where another count would be a conflict
		const undone = adapter.transaction?.(async (tx) => {
			expect(await change(tx)).toEqual([2, 1, 1, 0]);
			throw new Error("undo");
		});
		await expect(undone).rejects.toThrow("undo");
		expect(await change(adapter.tables)).toEqual([2, 1, 1, 0]);
	});

	test("share the queries that are already built", async () => {
		const { db, transaction } = setup();
		const change = () =>
			transaction?.(async (tx) => {
				await tx.users.insert({ id: "a", email: "a@b.c" });
				await tx.users.update({ column: "id", operator: "eq", value: "a" }, { name: null });
				await tx.users.delete({ column: "id", operator: "eq", value: "a" });
			});
		await change();

		const session: { prepareQuery(...args: unknown[]): unknown } = Reflect.get(db, "session");
		const prepareQuery = spyOn(session, "prepareQuery");
		await change();
		expect(prepareQuery).not.toHaveBeenCalled();
	});
});
