import { afterAll, describe, expect, test } from "bun:test";
import { AdapterError } from "@nyx-auth/core";
import { blob, datetime, mysqlTable, unique, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2/promise";
import { DrizzleAdapter } from "../src";
import { affectedRows } from "../src/drivers/mysql";
import { runAdapterConformance } from "./conformance";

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

const users = mysqlTable("users", {
	id: varchar("id", { length: 64 }).primaryKey(),
	email: varchar("email", { length: 255 }).notNull().unique(),
	nickname: varchar("nickname", { length: 255 }),
});

const sessions = mysqlTable("sessions", {
	id: varchar("id", { length: 64 }).primaryKey(),
	userId: varchar("user_id", { length: 64 })
		.notNull()
		.references(() => users.id, { onDelete: "cascade" }),
	secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
	createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull(),
	lastVerifiedAt: datetime("last_verified_at", { mode: "date", fsp: 3 }).notNull(),
	ipAddress: varchar("ip_address", { length: 64 }),
});

const uniqueUsers = mysqlTable(
	"unique_users",
	{
		id: varchar("id", { length: 64 }).primaryKey(),
		username: varchar("username", { length: 255 }).notNull(),
		email: varchar("email", { length: 255 }).notNull().unique(),
		nickname: varchar("nickname", { length: 255 }).notNull(),
		tenant: varchar("tenant", { length: 64 }).notNull(),
		code: varchar("code", { length: 64 }).notNull(),
	},
	(t) => [uniqueIndex("unique_users_username_idx").on(t.username), unique("unique_users_tenant_code_key").on(t.tenant, t.code)]
);

// MySQL has no in-process option, so these tests need a server. Point MYSQL_URL at an
// empty, disposable database (the tables are dropped and recreated), for example:
//   docker run --rm -d -p 3306:3306 -e MYSQL_ROOT_PASSWORD=test -e MYSQL_DATABASE=nyx mysql:8.4
//   MYSQL_URL=mysql://root:test@127.0.0.1:3306/nyx bun test
// The test database is local and disposable, so allowPublicKeyRetrieval (needed for MySQL 8.4's
// caching_sha2_password over plain TCP) is acceptable here; do not copy it into production config.
const url = process.env.MYSQL_URL;

if (!url) {
	describe.skip("DrizzleAdapter mysql (set MYSQL_URL to run)", () => {
		test("conformance", () => {});
	});
} else {
	const promisePool = createPool({ uri: url, timezone: "Z", multipleStatements: true, allowPublicKeyRetrieval: true });
	// drizzle needs the callback-style pool underneath: only it exposes `config`.
	const callbackPool = promisePool.pool;
	afterAll(() => promisePool.end());

	let schema: Promise<unknown> | undefined;
	async function freshDatabase() {
		schema ??= promisePool.query(`
			DROP TABLE IF EXISTS sessions, users, unique_users;
			CREATE TABLE users (id VARCHAR(64) PRIMARY KEY, email VARCHAR(255) NOT NULL UNIQUE, nickname VARCHAR(255));
			CREATE TABLE sessions (
				id VARCHAR(64) PRIMARY KEY,
				user_id VARCHAR(64) NOT NULL,
				secret_hash BLOB NOT NULL,
				created_at DATETIME(3) NOT NULL,
				last_verified_at DATETIME(3) NOT NULL,
				ip_address VARCHAR(64),
				FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
			);
			CREATE TABLE unique_users (
				id VARCHAR(64) PRIMARY KEY,
				username VARCHAR(255) NOT NULL,
				email VARCHAR(255) NOT NULL UNIQUE,
				nickname VARCHAR(255) NOT NULL,
				tenant VARCHAR(64) NOT NULL,
				code VARCHAR(64) NOT NULL,
				CONSTRAINT unique_users_tenant_code_key UNIQUE (tenant, code)
			);
			CREATE UNIQUE INDEX unique_users_username_idx ON unique_users (username);
		`);
		await schema;
		await promisePool.query("DELETE FROM sessions; DELETE FROM users; DELETE FROM unique_users;");
		return drizzle({ client: callbackPool });
	}

	runAdapterConformance("mysql", async () => {
		const db = await freshDatabase();
		return {
			adapter: DrizzleAdapter.mysql({ db, tables: { sessions, users }, uniqueKeys: ["email"] }),
			reportsViolatedFields: false,
			countSessions: async () => {
				const [rows] = await promisePool.query("SELECT COUNT(*) AS count FROM sessions");
				return Number((rows as { count: number }[])[0]?.count ?? 0);
			},
		};
	});

	describe("DrizzleAdapter mysql unique attribute detection", () => {
		async function createAdapter() {
			const db = await freshDatabase();
			const adapter = DrizzleAdapter.mysql({ db, tables: { sessions, users: uniqueUsers }, uniqueKeys: ["email", "username"] });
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

		test("compares with the column collation, case-insensitive by default", async () => {
			const adapter = await createAdapter();

			expect((await adapter.findUserByUniqueAttribute("username", "Alice"))?.id).toBe("user-1");
		});

		test("throws for non-unique and composite-unique columns", async () => {
			const adapter = await createAdapter();

			for (const key of ["nickname", "tenant", "code"] as const) {
				// @ts-expect-error the types only accept declared unique keys; this checks the runtime guard too
				await expect(adapter.findUserByUniqueAttribute(key, "x")).rejects.toBeInstanceOf(AdapterError);
			}
		});
	});
}
