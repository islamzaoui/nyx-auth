import { describe, expect, expectTypeOf, test } from "bun:test";

import type { Adapter, Attributes } from "@nyx-auth/core";
import * as mysql from "drizzle-orm/mysql-core";
import * as pg from "drizzle-orm/pg-core";
import * as sqlite from "drizzle-orm/sqlite-core";

import { mysqlAdapter } from "../src/mysql";
import { postgresAdapter } from "../src/postgres";
import { sqliteAdapter } from "../src/sqlite";

// These are checked by `bun check`: the functions taking a `db` are never called.

type ExpectedAdapter = Adapter<
	Attributes<{ ipAddress: string; userAgent: string | null }, { ipAddress: string; userAgent?: string | null | undefined }>,
	Attributes<{ email: string; createdAt: Date }, { email: string; createdAt?: Date | undefined }>
>;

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
			expectTypeOf(adapter).toEqualTypeOf<ExpectedAdapter>();
		};
	});

	test("infers the attributes of PostgreSQL tables", () => {
		(db: pg.PgAsyncDatabase<any, any>) => {
			const adapter = postgresAdapter({ db, tables: { sessions: pgSessions, users: pgUsers } });
			expectTypeOf(adapter).toEqualTypeOf<ExpectedAdapter>();
		};
	});

	test("infers the attributes of MySQL tables", () => {
		(db: mysql.MySqlAsyncDatabase<any, any>) => {
			const adapter = mysqlAdapter({ db, tables: { sessions: mysqlSessions, users: mysqlUsers } });
			expectTypeOf(adapter).toEqualTypeOf<ExpectedAdapter>();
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
	});
});
