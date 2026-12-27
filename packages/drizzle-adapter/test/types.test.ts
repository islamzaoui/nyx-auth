import { describe, expect, expectTypeOf, test } from "bun:test";

import type { AdapterTable, Attributes, SessionColumns, UserColumns } from "@nyx-auth/core";
import * as mysql from "drizzle-orm/mysql-core";
import * as pg from "drizzle-orm/pg-core";
import * as sqlite from "drizzle-orm/sqlite-core";

import { mysqlAdapter } from "../src/mysql";
import { postgresAdapter } from "../src/postgres";
import { sqliteAdapter } from "../src/sqlite";

// These are checked by `bun check`: the functions taking a `db` are never called.

/** The attributes of each table, read from its methods as `Nyx` does. */
type AttributesOf<Table, Columns> = Table extends { insert(row: infer Insert): Promise<infer Select> }
	? { select: Without<Select, keyof Columns>; insert: Without<Insert, keyof Columns> }
	: never;
type Without<Row, Columns> = { [Key in keyof Row as Exclude<Key, Columns>]: Row[Key] };

type ExpectedSessions = Attributes<{ ipAddress: string; userAgent: string | null }, { ipAddress: string; userAgent?: string | null | undefined }>;
type ExpectedUsers = Attributes<{ email: string; createdAt: Date }, { email: string; createdAt?: Date | undefined }>;

const sqliteUsers = sqlite.sqliteTable("users", (t) => ({
	id: t.text().primaryKey(),
	email: t.text().notNull(),
	createdAt: t
		.integer({ mode: "timestamp" })
		.notNull()
		.$default(() => new Date()),
}));
const sqliteSessions = sqlite.sqliteTable("sessions", (t) => ({
	id: t.text().primaryKey(),
	userId: t.text().notNull(),
	secretHash: t.blob({ mode: "buffer" }).notNull(),
	createdAt: t.integer({ mode: "timestamp" }).notNull(),
	lastVerifiedAt: t.integer({ mode: "timestamp" }).notNull(),
	ipAddress: t.text().notNull(),
	userAgent: t.text(),
}));

const pgUsers = pg.pgTable("users", (t) => ({
	id: t.text().primaryKey(),
	email: t.text().notNull(),
	createdAt: t.timestamp().notNull().defaultNow(),
}));
const pgSessions = pg.pgTable("sessions", (t) => ({
	id: t.text().primaryKey(),
	userId: t.text().notNull(),
	secretHash: pg.bytea().notNull(),
	createdAt: t.timestamp().notNull(),
	lastVerifiedAt: t.timestamp().notNull(),
	ipAddress: t.text().notNull(),
	userAgent: t.text(),
}));

const mysqlUsers = mysql.mysqlTable("users", (t) => ({
	id: t.varchar({ length: 255 }).primaryKey(),
	email: t.text().notNull(),
	createdAt: t.timestamp().notNull().defaultNow(),
}));
const mysqlSessions = mysql.mysqlTable("sessions", (t) => ({
	id: t.varchar({ length: 255 }).primaryKey(),
	userId: t.varchar({ length: 255 }).notNull(),
	secretHash: t.blob({ mode: "buffer" }).notNull(),
	createdAt: t.timestamp().notNull(),
	lastVerifiedAt: t.timestamp().notNull(),
	ipAddress: t.text().notNull(),
	userAgent: t.text(),
}));

describe("adapter types", () => {
	test("infers the attributes of SQLite tables", () => {
		(db: sqlite.SQLiteAsyncDatabase<any, any, any>) => {
			const adapter = sqliteAdapter({ db, tables: { sessions: sqliteSessions, users: sqliteUsers } });
			expectTypeOf<AttributesOf<typeof adapter.tables.sessions, SessionColumns>>().toEqualTypeOf<ExpectedSessions>();
			expectTypeOf<AttributesOf<typeof adapter.tables.users, UserColumns>>().toEqualTypeOf<ExpectedUsers>();
		};
	});

	test("infers the attributes of PostgreSQL tables", () => {
		(db: pg.PgAsyncDatabase<any, any>) => {
			const adapter = postgresAdapter({ db, tables: { sessions: pgSessions, users: pgUsers } });
			expectTypeOf<AttributesOf<typeof adapter.tables.sessions, SessionColumns>>().toEqualTypeOf<ExpectedSessions>();
			expectTypeOf<AttributesOf<typeof adapter.tables.users, UserColumns>>().toEqualTypeOf<ExpectedUsers>();
		};
	});

	test("infers the attributes of MySQL tables", () => {
		(db: mysql.MySqlAsyncDatabase<any, any>) => {
			const adapter = mysqlAdapter({ db, tables: { sessions: mysqlSessions, users: mysqlUsers } });
			expectTypeOf<AttributesOf<typeof adapter.tables.sessions, SessionColumns>>().toEqualTypeOf<ExpectedSessions>();
			expectTypeOf<AttributesOf<typeof adapter.tables.users, UserColumns>>().toEqualTypeOf<ExpectedUsers>();
		};
	});

	test("infers any other table under its name", () => {
		type Accounts = Attributes<{ provider: "google"; label: string | null }, { provider: "google"; label?: string | null | undefined }>;
		const sqliteAccounts = sqlite.sqliteTable("accounts", (t) => ({ provider: t.text({ enum: ["google"] }).notNull(), label: t.text() }));
		const pgAccounts = pg.pgTable("accounts", (t) => ({ provider: t.text({ enum: ["google"] }).notNull(), label: t.text() }));
		const mysqlAccounts = mysql.mysqlTable("accounts", (t) => ({ provider: t.text({ enum: ["google"] }).notNull(), label: t.text() }));

		(sqliteDb: sqlite.SQLiteAsyncDatabase<any, any, any>, pgDb: pg.PgAsyncDatabase<any, any>, mysqlDb: mysql.MySqlAsyncDatabase<any, any>) => {
			const adapters = [
				sqliteAdapter({ db: sqliteDb, tables: { sessions: sqliteSessions, users: sqliteUsers, accounts: sqliteAccounts } }),
				postgresAdapter({ db: pgDb, tables: { sessions: pgSessions, users: pgUsers, accounts: pgAccounts } }),
				mysqlAdapter({ db: mysqlDb, tables: { sessions: mysqlSessions, users: mysqlUsers, accounts: mysqlAccounts } }),
			] as const;
			expectTypeOf(adapters[0].tables.accounts).toEqualTypeOf<AdapterTable<Accounts>>();
			expectTypeOf(adapters[1].tables.accounts).toEqualTypeOf<AdapterTable<Accounts>>();
			expectTypeOf(adapters[2].tables.accounts).toEqualTypeOf<AdapterTable<Accounts>>();

			// @ts-expect-error -- a table of another database
			sqliteAdapter({ db: sqliteDb, tables: { sessions: sqliteSessions, users: sqliteUsers, accounts: pgAccounts } });
		};
	});

	test("rejects tables with missing, nullable or mistyped base columns", () => {
		const nullableUserId = pg.pgTable("sessions", (t) => ({
			id: t.text().primaryKey(),
			userId: t.text(),
			secretHash: pg.bytea().notNull(),
			createdAt: t.timestamp().notNull(),
			lastVerifiedAt: t.timestamp().notNull(),
		}));
		const stringDate = mysql.mysqlTable("sessions", (t) => ({
			id: t.varchar({ length: 255 }).primaryKey(),
			userId: t.varchar({ length: 255 }).notNull(),
			secretHash: t.blob({ mode: "buffer" }).notNull(),
			createdAt: t.timestamp({ mode: "string" }).notNull(),
			lastVerifiedAt: t.timestamp().notNull(),
		}));

		(db: sqlite.SQLiteAsyncDatabase<any, any, any>) =>
			// @ts-expect-error -- the users table has none of the other session columns
			sqliteAdapter({ db, tables: { sessions: sqliteUsers, users: sqliteUsers } });
		(db: pg.PgAsyncDatabase<any, any>) =>
			// @ts-expect-error -- userId is nullable
			postgresAdapter({ db, tables: { sessions: nullableUserId, users: pgUsers } });
		(db: mysql.MySqlAsyncDatabase<any, any>) =>
			// @ts-expect-error -- createdAt is a string
			mysqlAdapter({ db, tables: { sessions: stringDate, users: mysqlUsers } });
	});

	test("rejects tables with the same name", () => {
		const sessions = sqlite.sqliteTable("users", (t) => ({
			id: t.text().primaryKey(),
			userId: t.text().notNull(),
			secretHash: t.blob({ mode: "buffer" }).notNull(),
			createdAt: t.integer({ mode: "timestamp" }).notNull(),
			lastVerifiedAt: t.integer({ mode: "timestamp" }).notNull(),
		}));

		// @ts-expect-error -- the db is never reached
		expect(() => sqliteAdapter({ db: undefined, tables: { sessions, users: sqliteUsers } })).toThrow("must be different tables");
		// Under another name, a plugin could write to the users table
		// @ts-expect-error -- the db is never reached
		expect(() => sqliteAdapter({ db: undefined, tables: { sessions: sqliteSessions, users: sqliteUsers, people: sqliteUsers } })).toThrow(
			"users and people must be different tables"
		);
	});
});
