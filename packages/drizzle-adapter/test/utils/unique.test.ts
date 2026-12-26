import { describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import * as mysql from "drizzle-orm/mysql-core";
import * as pg from "drizzle-orm/pg-core";
import * as sqlite from "drizzle-orm/sqlite-core";

import { getUniqueColumn, uniqueColumns } from "../../src/utils/unique";

// `snakeCase` and renamed columns check that columns are matched by key and not by database name
const pgUsers = pg.snakeCase.table(
	"users",
	{
		id: pg.text().primaryKey(),
		email: pg.text("email_address").unique(),
		phoneNumber: pg.text(),
		userName: pg.text(),
		tenantId: pg.text(),
		slug: pg.text(),
		nickname: pg.text(),
		partial: pg.text(),
		indexed: pg.text(),
	},
	(t) => [
		pg.unique().on(t.phoneNumber),
		pg.uniqueIndex().on(t.userName),
		pg.unique().on(t.tenantId, t.slug),
		pg.uniqueIndex().on(sql`lower(${t.nickname})`),
		pg.uniqueIndex().on(t.partial).where(sql`${t.partial} <> ''`),
		pg.index().on(t.indexed),
	]
);

const sqliteUsers = sqlite.snakeCase.table(
	"users",
	{
		id: sqlite.text().primaryKey(),
		email: sqlite.text("email_address").unique(),
		phoneNumber: sqlite.text(),
		userName: sqlite.text(),
		tenantId: sqlite.text(),
		slug: sqlite.text(),
		nickname: sqlite.text(),
		partial: sqlite.text(),
		indexed: sqlite.text(),
	},
	(t) => [
		sqlite.unique().on(t.phoneNumber),
		sqlite.uniqueIndex("a").on(t.userName),
		sqlite.unique().on(t.tenantId, t.slug),
		sqlite.uniqueIndex("b").on(sql`lower(${t.nickname})`),
		sqlite.uniqueIndex("c").on(t.partial).where(sql`${t.partial} <> ''`),
		sqlite.index("d").on(t.indexed),
	]
);

const mysqlUsers = mysql.snakeCase.table(
	"users",
	{
		id: mysql.varchar({ length: 255 }).primaryKey(),
		email: mysql.varchar("email_address", { length: 255 }).unique(),
		phoneNumber: mysql.varchar({ length: 255 }),
		userName: mysql.varchar({ length: 255 }),
		tenantId: mysql.varchar({ length: 255 }),
		slug: mysql.varchar({ length: 255 }),
		nickname: mysql.varchar({ length: 255 }),
		indexed: mysql.varchar({ length: 255 }),
	},
	(t) => [
		mysql.unique().on(t.phoneNumber),
		mysql.uniqueIndex("a").on(t.userName),
		mysql.unique().on(t.tenantId, t.slug),
		mysql.uniqueIndex("b").on(sql`(lower(${t.nickname}))`),
		mysql.index("c").on(t.indexed),
	]
);

describe("uniqueColumns", () => {
	test.each([
		["sqlite", uniqueColumns(sqliteUsers, sqlite.getTableConfig(sqliteUsers))],
		["postgres", uniqueColumns(pgUsers, pg.getTableConfig(pgUsers))],
		["mysql", uniqueColumns(mysqlUsers, mysql.getTableConfig(mysqlUsers))],
	])("finds only the columns that are unique on their own (%s)", (_dialect, columns) => {
		expect([...columns.keys()]).toEqual(["id", "email", "phoneNumber", "userName"]);
	});

	test("tells which columns can be used instead", () => {
		const columns = uniqueColumns(pgUsers, pg.getTableConfig(pgUsers));

		expect(() => getUniqueColumn(pgUsers, columns, "slug")).toThrow(
			expect.objectContaining({
				code: "FIELD_NOT_UNIQUE",
				cause: new Error('"slug" is not a unique column of the "users" table. Unique columns: id, email, phoneNumber, userName'),
			})
		);
	});
});
