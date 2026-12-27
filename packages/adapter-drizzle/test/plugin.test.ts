import { Database } from "bun:sqlite";
import { describe, expect, expectTypeOf, test } from "bun:test";

import { type AdapterError, type DatabaseTable, Nyx, NyxError, type NyxPlugin } from "@nyx-auth/core";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { primaryKey, snakeCase, unique } from "drizzle-orm/sqlite-core";

import { sqliteAdapter } from "../src/sqlite";

// A plugin that stores its data in a table of the application, like OAuth would.

interface AccountsAPI<Provider extends string> {
	find(provider: Provider, providerAccountId: string): Promise<{ userId: string } | null>;
	link(userId: string, provider: Provider, providerAccountId: string): Promise<void>;
}

/** The columns the plugin reads, then those it writes. Others must be optional when inserting. */
type AccountsTable<Name extends string, Provider extends string> = DatabaseTable<
	Name,
	{ provider: string; providerAccountId: string; userId: string },
	{ provider: Provider; providerAccountId: string; userId: string }
>;

function accounts<const Provider extends string, const Table extends string>(options: {
	providers: readonly Provider[];
	table: Table;
}): NyxPlugin<"accounts", AccountsAPI<Provider>, { tables: { accounts: AccountsTable<Table, Provider> } }> {
	return {
		id: "accounts",
		tables: { accounts: { name: options.table } },
		init: ({ db }) => ({
			find: (provider, providerAccountId) => db.accounts.findUnique({ where: { provider, providerAccountId }, select: { userId: true } }),
			async link(userId, provider, providerAccountId) {
				await db.accounts.create({ data: { provider, providerAccountId, userId } });
			},
		}),
	};
}

const users = snakeCase.table("users", (t) => ({ id: t.text().primaryKey(), email: t.text().notNull().unique() }));
const sessions = snakeCase.table("sessions", (t) => ({
	id: t.text().primaryKey(),
	userId: t.text().notNull(),
	secretHash: t.blob({ mode: "buffer" }).notNull(),
	createdAt: t.integer({ mode: "timestamp" }).notNull(),
	lastVerifiedAt: t.integer({ mode: "timestamp" }).notNull(),
}));
const oauthAccounts = snakeCase.table(
	"oauth_accounts",
	(t) => ({
		provider: t.text({ enum: ["google", "github"] }).notNull(),
		providerAccountId: t.text().notNull(),
		userId: t
			.text()
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		createdAt: t
			.integer({ mode: "timestamp" })
			.notNull()
			.$default(() => new Date()),
	}),
	(t) => [primaryKey({ columns: [t.provider, t.providerAccountId] }), unique().on(t.userId, t.provider)]
);

function setup() {
	const client = new Database(":memory:");
	client.run("PRAGMA foreign_keys = ON");
	client.run("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE)");
	client.run("CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, secret_hash BLOB, created_at INTEGER, last_verified_at INTEGER)");
	client.run(`CREATE TABLE oauth_accounts (
		provider TEXT NOT NULL,
		provider_account_id TEXT NOT NULL,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		created_at INTEGER NOT NULL,
		PRIMARY KEY (provider, provider_account_id),
		UNIQUE (user_id, provider)
	)`);
	const db = drizzle({ client });
	return {
		adapter: sqliteAdapter({ db, tables: { sessions, users, accounts: oauthAccounts } }),
		session: { mapSessionAttributes: () => ({}) },
		user: { mapUserAttributes: () => ({}) },
	};
}

describe("a plugin with its own table", () => {
	test("reads and writes the table chosen by the application", async () => {
		const nyx = new Nyx({ ...setup(), plugins: [accounts({ providers: ["google", "github"], table: "accounts" })] });
		const { id } = await nyx.user.create({ email: "a@b.c" });

		expect(await nyx.auth.accounts.find("google", "1")).toBeNull();
		await nyx.auth.accounts.link(id, "google", "1");
		expect(await nyx.auth.accounts.find("google", "1")).toEqual({ userId: id });
		expect(await nyx.auth.accounts.find("github", "1")).toBeNull();

		await nyx.user.delete(id);
		expect(await nyx.auth.accounts.find("google", "1")).toBeNull();
	});

	test("gets a NyxError with the reason when a query fails", async () => {
		const nyx = new Nyx({ ...setup(), plugins: [accounts({ providers: ["google"], table: "accounts" })] });
		const { id } = await nyx.user.create({ email: "a@b.c" });
		await nyx.auth.accounts.link(id, "google", "1");
		const error = await nyx.auth.accounts.link(id, "google", "1").catch((error: unknown) => error);

		if (!NyxError.is("ADAPTER_ERROR", error)) throw new Error("Expected a NyxError", { cause: error });
		expect(error.cause as AdapterError).toMatchObject({ name: "AdapterError", code: "UNIQUE_VIOLATION", operation: "accounts.insert" });
	});

	// These are checked by `bun check`: the function is never called.
	test("checks the table against what the plugin requires", () => {
		(options: ReturnType<typeof setup>) => {
			const nyx = new Nyx({ ...options, plugins: [accounts({ providers: ["google"], table: "accounts" })] });
			expectTypeOf(nyx.auth.accounts.find).parameter(0).toEqualTypeOf<"google">();

			// @ts-expect-error -- not a table of the adapter
			new Nyx({ ...options, plugins: [accounts({ providers: ["google"], table: "oauth" })] });
			// @ts-expect-error -- plugins have no access to the users table
			new Nyx({ ...options, plugins: [accounts({ providers: ["google"], table: "users" })] });
			// @ts-expect-error -- not in the enum of the provider column
			new Nyx({ ...options, plugins: [accounts({ providers: ["google", "facebook"], table: "accounts" })] });
		};
	});
});
