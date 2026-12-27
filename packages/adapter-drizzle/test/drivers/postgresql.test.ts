import { expect, spyOn, test } from "bun:test";

import { PGlite } from "@electric-sql/pglite";
import { bytea, integer, pgSchema, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";

import { postgresAdapter } from "../../src/postgres";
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

function accountsTable(name: string) {
	return pgTable(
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
const organizations = pgTable("organizations", {
	id: text("id")
		.primaryKey()
		.$default(() => crypto.randomUUID()),
	name: text("name").notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});
const members = pgTable(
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
		CREATE TABLE accounts (
			provider TEXT NOT NULL,
			provider_account_id TEXT NOT NULL,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			label TEXT,
			PRIMARY KEY (provider, provider_account_id),
		UNIQUE (user_id, label)
		);
		${createSessionsSql("sessions", { userId: "REFERENCES users(id) ON DELETE CASCADE" })}
		${createSessionsSql("restrict_sessions", { userId: "REFERENCES users(id)" })}
		${createSessionsSql("orphan_sessions")}
		${createSessionsSql("text_hash_sessions", { hash: "TEXT" })}
		CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL);
		CREATE TABLE members (
		organization_id TEXT NOT NULL,
		user_id TEXT NOT NULL,
		role TEXT NOT NULL,
		visits INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (organization_id, user_id),
		FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
	);
	`);

	const db = drizzle({ client });
	return {
		adapter: postgresAdapter({ db, tables: { sessions, users, accounts, organizations, members } }),
		restrictAdapter: postgresAdapter({ db, tables: { sessions: restrictSessions, users, accounts } }),
		orphanAdapter: postgresAdapter({ db, tables: { sessions: orphanSessions, users, accounts } }),
		// @ts-expect-error -- a text secretHash column is the misconfiguration under test
		textHashAdapter: postgresAdapter({ db, tables: { sessions: textHashSessions, users, accounts } }),
		missingAdapter: postgresAdapter({
			db,
			tables: { sessions: sessionsTable("missing_sessions"), users: usersTable("missing_users"), accounts: accountsTable("missing_accounts") },
		}),
		async reset() {
			for (const table of [members, organizations, accounts, sessions, restrictSessions, orphanSessions, textHashSessions, users])
				await db.delete(table);
		},
		async close() {
			await client.close();
		},
	};
}

testDriver("postgresql", open, { abortsOnError: true });

test("postgresql driver joins same-named tables in different schemas", async () => {
	const users = pgSchema("a").table("entries", { id: text("id").primaryKey() });
	const sessions = pgSchema("b").table("entries", { ...baseColumns, secretHash: bytea("secret_hash").notNull() });
	const client = await PGlite.create();
	await client.exec(`CREATE SCHEMA a; CREATE SCHEMA b; CREATE TABLE a.entries (id TEXT PRIMARY KEY); ${createSessionsSql("b.entries")}`);
	const adapter = postgresAdapter({ db: drizzle({ client }), tables: { sessions, users } });

	const now = new Date();
	await adapter.tables.users.insert({ id: "u1" });
	await adapter.tables.sessions.insert({ id: "s1", userId: "u1", secretHash: Buffer.alloc(32), createdAt: now, lastVerifiedAt: now });

	const joins = [{ as: "$user", table: "users", column: "userId", references: "id", columns: ["id"] }];
	const found: object[] = await adapter.tables.sessions.find({ columns: ["id", "userId"], joins });
	expect(found).toEqual([{ id: "s1", userId: "u1", $user: { id: "u1" } }]);
	await client.close();
});

test("postgresql driver never names its statements, which connection poolers may not support", async () => {
	const client = await PGlite.create();
	await client.exec("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, role TEXT NOT NULL DEFAULT 'member')");
	const db = drizzle({ client });
	const session: { prepareQuery(...args: unknown[]): unknown } = Reflect.get(db, "session");
	const prepareQuery = spyOn(session, "prepareQuery");
	const adapter = postgresAdapter({ db, tables: { sessions, users } });

	const find = (id: string) => adapter.tables.users.find({ where: { column: "id", operator: "eq", value: id }, columns: ["id"] });
	expect(await Promise.all([find("u1"), find("u2")])).toEqual([[], []]);

	// Built once, with the name as the third argument
	expect(prepareQuery.mock.calls.map((args) => args[2])).toEqual([false]);
	await client.close();
});
