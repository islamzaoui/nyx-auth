import { beforeEach, describe, expect, expectTypeOf, test } from "bun:test";

import {
	type Attributes,
	type DatabaseClient,
	type DatabaseTable,
	type DatabaseWhere,
	Nyx,
	NyxError,
	type NyxPlugin,
	type PluginContext,
} from "@nyx-auth/core";
import type { TestDatabase } from "./contract";

type AccountRow = { provider: "google" | "github"; providerAccountId: string; userId: string; label: string | null };
type OrganizationRow = { id: string; name: string; createdAt: Date };
type MemberRow = { organizationId: string; userId: string; role: string; visits: number };

/** The additional tables every driver must infer from its own version of them. */
export type PluginTestTables = {
	accounts: Attributes<AccountRow, Omit<AccountRow, "label"> & { label?: string | null | undefined }>;
	organizations: Attributes<OrganizationRow, Omit<OrganizationRow, "id"> & { id?: string | undefined }>;
	members: Attributes<MemberRow, Omit<MemberRow, "visits"> & { visits?: number | undefined }>;
};

const organizationRelations = { members: { type: "many", table: "members", column: "id", references: "organizationId" } } as const;
const memberRelations = { organization: { type: "one", table: "orgs", column: "organizationId", references: "id" } } as const;

type Tables = {
	accounts: DatabaseTable<"accounts", AccountRow, Omit<AccountRow, "label"> & { label?: string | null }>;
	// Under another name than in the adapter
	orgs: DatabaseTable<"organizations", OrganizationRow, Omit<OrganizationRow, "id"> & { id?: string }, typeof organizationRelations>;
	members: DatabaseTable<"members", MemberRow, Omit<MemberRow, "visits"> & { visits?: number }, typeof memberRelations>;
};

type Database = DatabaseClient<Tables>;

/** Gives the tests its context. */
function exposed(): NyxPlugin<"exposed", { ctx: PluginContext<{ tables: Tables }> }, { tables: Tables }> {
	return {
		id: "exposed",
		tables: {
			accounts: { name: "accounts" },
			orgs: { name: "organizations", relations: organizationRelations },
			members: { name: "members", relations: memberRelations },
		},
		init: (ctx) => ({ ctx }),
	};
}

function onlyAccounts(): NyxPlugin<"onlyAccounts", { db: DatabaseClient<Pick<Tables, "accounts">> }, { tables: Pick<Tables, "accounts"> }> {
	return { id: "onlyAccounts", tables: { accounts: { name: "accounts" } }, init: ({ db }) => ({ db }) };
}

const session = { mapSessionAttributes: () => ({}) };
const user = { mapUserAttributes: () => ({}) };

const CREATED_AT = new Date("2026-01-01T00:00:00.123Z");
const DAY_MS = 24 * 60 * 60 * 1000;

async function expectError(promise: Promise<unknown>, expected: { code: string; cause: object }) {
	const error = await promise.then(
		() => {
			throw new Error("Expected the promise to reject");
		},
		(error: unknown) => error
	);
	expect(error).toBeInstanceOf(NyxError);
	expect(error).toMatchObject(expected);
}

const INVALID_QUERY = { code: "ADAPTER_ERROR", cause: { name: "AdapterError", code: "INVALID_QUERY" } };
const NOT_UNIQUE = { code: "FIELD_NOT_UNIQUE", cause: { name: "AdapterError", code: "FIELD_NOT_UNIQUE" } };

/** Runs the queries of plugins against a real database. */
export function testPluginDatabase(getDatabase: () => TestDatabase) {
	describe("plugin database", () => {
		let ctx: PluginContext<{ tables: Tables }>;
		let db: Database;

		beforeEach(async () => {
			const { adapter } = getDatabase();
			ctx = new Nyx({ adapter, session, user, plugins: [exposed()] }).auth.exposed.ctx;
			db = ctx.db;
			await adapter.tables.users.insert({ id: "u1", email: "u1@b.c" });
			await adapter.tables.users.insert({ id: "u2", email: "u2@b.c" });
		});

		const google = { provider: "google", providerAccountId: "1", userId: "u1", label: null } as const;
		const github = { provider: "github", providerAccountId: "1", userId: "u1", label: "work" } as const;

		async function seedAccounts() {
			expect(await db.accounts.createMany({ data: [google, github] })).toEqual({ count: 2 });
		}

		/** `a`, `b` and `c`, created one day apart. `a` has two members, `b` one. */
		async function seedOrgs() {
			await db.orgs.createMany({
				data: ["a", "b", "c"].map((id, day) => ({ id, name: `Org ${id}`, createdAt: new Date(CREATED_AT.getTime() + day * DAY_MS) })),
			});
			await db.members.createMany({
				data: [
					{ organizationId: "a", userId: "u1", role: "owner" },
					{ organizationId: "a", userId: "u2", role: "member" },
					{ organizationId: "b", userId: "u2", role: "owner" },
				],
			});
		}

		const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

		test("create returns the stored row, with defaults and generated values", async () => {
			expect(await db.accounts.create({ data: { provider: "google", providerAccountId: "1", userId: "u1" } })).toEqual(google);

			const org = await db.orgs.create({ data: { name: "Org", createdAt: CREATED_AT, id: undefined } });
			expect(org).toEqual({ id: expect.any(String), name: "Org", createdAt: CREATED_AT });
			expect(await db.orgs.findUnique({ where: { id: org.id } })).toEqual(org);
		});

		test("create and createMany report duplicates and missing references", async () => {
			await seedAccounts();

			const duplicate = { code: "ADAPTER_ERROR", cause: { name: "AdapterError", code: "UNIQUE_VIOLATION" } };
			await expectError(db.accounts.create({ data: google }), duplicate);
			// None of the rows are inserted
			await expectError(db.accounts.createMany({ data: [{ ...google, providerAccountId: "2", label: "new" }, google] }), duplicate);
			expect(await db.accounts.count()).toBe(2);
			await expectError(db.accounts.create({ data: { ...google, providerAccountId: "3", userId: "missing" } }), {
				code: "ADAPTER_ERROR",
				cause: { code: "FOREIGN_KEY_VIOLATION" },
			});
			expect(await db.accounts.createMany({ data: [] })).toEqual({ count: 0 });
		});

		test("findUnique finds a row by any unique key, including composite ones", async () => {
			await seedAccounts();

			expect(await db.accounts.findUnique({ where: { provider: "github", providerAccountId: "1" } })).toEqual(github);
			expect(await db.accounts.findUnique({ where: { userId: "u1", label: "work" } })).toEqual(github);
			expect(await db.accounts.findUnique({ where: { provider: "github", providerAccountId: "2" } })).toBeNull();
			// Other columns can narrow it further
			expect(await db.accounts.findUnique({ where: { provider: "github", providerAccountId: "1", userId: "u2" } })).toBeNull();
		});

		test("unique lookups reject anything but the values of a unique key", async () => {
			await seedAccounts();

			for (const where of [{ provider: "google" as const }, { providerAccountId: "1" }, { userId: "u1" }]) {
				await expectError(db.accounts.findUnique({ where }), NOT_UNIQUE);
				await expectError(db.accounts.update({ where, data: { label: "x" } }), NOT_UNIQUE);
				await expectError(db.accounts.delete({ where }), NOT_UNIQUE);
			}
			// What an unvalidated request body could contain
			const operator = { provider: "google", providerAccountId: { not: "" } } as unknown as { provider: "google" };
			await expectError(db.accounts.findUnique({ where: operator }), INVALID_QUERY);
			await expectError(db.accounts.delete({ where: operator }), INVALID_QUERY);
			expect(await db.accounts.count()).toBe(2);
		});

		test("where compares columns with every operator", async () => {
			await seedOrgs();
			const second = new Date(CREATED_AT.getTime() + DAY_MS);
			const find = async ({ where }: { where: DatabaseWhere<OrganizationRow> }) => ids(await db.orgs.findMany({ where, orderBy: { id: "asc" } }));

			expect(await find({ where: { createdAt: second } })).toEqual(["b"]);
			expect(await find({ where: { createdAt: { equals: second } } })).toEqual(["b"]);
			expect(await find({ where: { createdAt: { not: second } } })).toEqual(["a", "c"]);
			expect(await find({ where: { createdAt: { lt: second } } })).toEqual(["a"]);
			expect(await find({ where: { createdAt: { lte: second } } })).toEqual(["a", "b"]);
			expect(await find({ where: { createdAt: { gt: second } } })).toEqual(["c"]);
			expect(await find({ where: { createdAt: { gte: second, not: second } } })).toEqual(["c"]);
			expect(await find({ where: { id: { in: ["a", "c", "z"] } } })).toEqual(["a", "c"]);
			expect(await find({ where: { id: { notIn: ["a"] } } })).toEqual(["b", "c"]);
			expect(await find({ where: { id: { in: [] } } })).toEqual([]);
			expect(await find({ where: { id: { notIn: [] } } })).toEqual(["a", "b", "c"]);
		});

		test("where combines conditions", async () => {
			await seedOrgs();
			const find = async (where: DatabaseWhere<MemberRow>) =>
				(await db.members.findMany({ where, orderBy: [{ organizationId: "asc" }, { userId: "asc" }] })).map((row) => row.organizationId + row.userId);

			expect(await find({ role: "owner", userId: "u2" })).toEqual(["bu2"]);
			expect(await find({ OR: [{ role: "member" }, { organizationId: "b" }] })).toEqual(["au2", "bu2"]);
			expect(await find({ role: "owner", OR: [{ userId: "u1" }, { role: "member" }] })).toEqual(["au1"]);
			expect(await find({ AND: [{ role: "owner" }, { userId: "u1" }] })).toEqual(["au1"]);
			expect(await find({ NOT: { userId: "u2" } })).toEqual(["au1"]);
			expect(await find({ NOT: [{ userId: "u1" }, { organizationId: "b" }] })).toEqual(["au2"]);
		});

		test("where matches null columns", async () => {
			await seedAccounts();

			expect(await db.accounts.findMany({ where: { label: null } })).toEqual([google]);
			expect(await db.accounts.findMany({ where: { label: { not: null } } })).toEqual([github]);
			expect(await db.accounts.count({ where: { label: { equals: null } } })).toBe(1);
		});

		test("rejects arguments that could match more rows than intended", async () => {
			await seedAccounts();
			const invalid: unknown[] = [
				{},
				undefined,
				null,
				{ userId: undefined },
				{ provider: "google", userId: undefined },
				{ unknown: "1" },
				{ toString: "1" },
				{ userId: {} },
				{ userId: { equals: undefined } },
				{ userId: { unknown: "u1" } },
				{ userId: { in: ["u1", undefined] } },
				{ userId: { in: "u1" } },
				{ userId: { lt: null } },
				{ OR: [] },
				{ OR: [{}] },
				{ AND: [] },
				{ NOT: {} },
			];

			for (const value of invalid) {
				const where = value as { userId: string };
				await expectError(db.accounts.findMany({ where }), INVALID_QUERY);
				await expectError(db.accounts.findFirst({ where }), INVALID_QUERY);
				await expectError(db.accounts.count({ where }), INVALID_QUERY);
				await expectError(db.accounts.updateMany({ where, data: { label: "x" } }), INVALID_QUERY);
				await expectError(db.accounts.deleteMany({ where }), INVALID_QUERY);
			}
			// @ts-expect-error -- a typo, which would otherwise read every row
			await expectError(db.accounts.findMany({ wher: { userId: "u1" } }), INVALID_QUERY);
			// @ts-expect-error -- where is required to write
			await expectError(db.accounts.deleteMany({}), INVALID_QUERY);
			expect(await db.accounts.findMany({ orderBy: { provider: "asc" } })).toEqual([github, google]);
		});

		test("sorts, limits and skips", async () => {
			await seedOrgs();

			expect(ids(await db.orgs.findMany({ orderBy: { createdAt: "desc" } }))).toEqual(["c", "b", "a"]);
			expect(ids(await db.orgs.findMany({ orderBy: { id: "asc" }, take: 2 }))).toEqual(["a", "b"]);
			expect(ids(await db.orgs.findMany({ orderBy: { id: "asc" }, take: 1, skip: 1 }))).toEqual(["b"]);
			expect(ids(await db.orgs.findMany({ orderBy: { id: "asc" }, skip: 1 }))).toEqual(["b", "c"]);
			expect(await db.orgs.findMany({ take: 0 })).toEqual([]);
			expect((await db.orgs.findFirst({ orderBy: { id: "desc" } }))?.id).toBe("c");
			expect(await db.orgs.findFirst({ where: { id: "z" } })).toBeNull();
			await expectError(db.orgs.findMany({ take: -1 }), INVALID_QUERY);
			// @ts-expect-error -- not a direction
			await expectError(db.orgs.findMany({ orderBy: { id: "up" } }), INVALID_QUERY);
		});

		test("select and omit choose the columns, and their types", async () => {
			await seedAccounts();
			const where = { provider: "github", providerAccountId: "1" } as const;

			const selected = await db.accounts.findUnique({ where, select: { userId: true, label: true } });
			expectTypeOf(selected).toEqualTypeOf<{ userId: string; label: string | null } | null>();
			expect(selected).toEqual({ userId: "u1", label: "work" });

			const omitted = await db.accounts.findFirst({ where, omit: { label: true, userId: true } });
			expectTypeOf(omitted).toEqualTypeOf<{ provider: "google" | "github"; providerAccountId: string } | null>();
			expect(omitted).toEqual(where);

			// @ts-expect-error -- not a column
			await expectError(db.accounts.findMany({ select: { unknown: true } }), INVALID_QUERY);
			// @ts-expect-error -- only true is accepted
			await expectError(db.accounts.findMany({ omit: { label: false } }), INVALID_QUERY);
		});

		test("include loads relations, and their types", async () => {
			await seedOrgs();

			const orgs = await db.orgs.findMany({
				orderBy: { id: "asc" },
				select: { name: true },
				include: { members: { select: { userId: true }, where: { role: { not: "guest" } }, orderBy: { userId: "desc" } } },
			});
			expectTypeOf(orgs).toEqualTypeOf<{ name: string; members: { userId: string }[] }[]>();
			expect(orgs).toEqual([
				{ name: "Org a", members: [{ userId: "u2" }, { userId: "u1" }] },
				{ name: "Org b", members: [{ userId: "u2" }] },
				{ name: "Org c", members: [] },
			]);

			const member = await db.members.findUnique({
				where: { organizationId: "b", userId: "u2" },
				select: { role: true },
				include: { organization: { omit: { createdAt: true }, include: { members: true } } },
			});
			expectTypeOf(member).toEqualTypeOf<{ role: string; organization: { id: string; name: string; members: MemberRow[] } | null } | null>();
			expect(member).toEqual({
				role: "owner",
				organization: { id: "b", name: "Org b", members: [{ organizationId: "b", userId: "u2", role: "owner", visits: 0 }] },
			});

			// @ts-expect-error -- not a relation
			await expectError(db.orgs.findMany({ include: { users: true } }), INVALID_QUERY);
		});

		test("create inserts the rows of relations, all or none", async () => {
			const created = await db.orgs.create({
				data: {
					name: "Org",
					createdAt: CREATED_AT,
					members: {
						create: [
							{ userId: "u1", role: "owner" },
							{ userId: "u2", role: "member" },
						],
					},
				},
				select: { name: true },
				include: { members: { select: { userId: true }, orderBy: { userId: "asc" } } },
			});
			expect(created).toEqual({ name: "Org", members: [{ userId: "u1" }, { userId: "u2" }] });

			const duplicate = { userId: "u1", role: "owner" };
			await expectError(db.orgs.create({ data: { id: "x", name: "X", createdAt: CREATED_AT, members: { create: [duplicate, duplicate] } } }), {
				code: "ADAPTER_ERROR",
				cause: { code: "UNIQUE_VIOLATION" },
			});
			expect(await db.orgs.findUnique({ where: { id: "x" } })).toBeNull();
			expect(await db.members.count()).toBe(2);
		});

		test("update returns the row, even when it changes the key it was found by", async () => {
			await seedAccounts();

			expect(await db.accounts.update({ where: { userId: "u1", label: "work" }, data: { label: "home", userId: undefined } })).toEqual({
				...github,
				label: "home",
			});
			expect(
				await db.accounts.update({ where: { provider: "github", providerAccountId: "1" }, data: { providerAccountId: "2" }, select: { label: true } })
			).toEqual({ label: "home" });
			// `label` can't identify the row anymore
			expect(await db.accounts.update({ where: { userId: "u1", label: "home" }, data: { label: null } })).toEqual({
				...github,
				providerAccountId: "2",
				label: null,
			});
			// Some MySQL drivers don't count rows that already have the values
			expect(await db.accounts.update({ where: { provider: "github", providerAccountId: "2" }, data: { userId: "u1" } })).toEqual({
				...github,
				providerAccountId: "2",
				label: null,
			});
			expect(await db.accounts.update({ where: { provider: "github", providerAccountId: "9" }, data: { label: "x" } })).toBeNull();
			// @ts-expect-error -- not a column
			await expectError(db.accounts.update({ where: { provider: "github", providerAccountId: "2" }, data: { unknown: 1 } }), INVALID_QUERY);
		});

		test("updateMany counts the matching rows, so that only one of several calls succeeds", async () => {
			await seedOrgs();
			const visit = () => db.members.updateMany({ where: { organizationId: "a", userId: "u1", visits: 0 }, data: { visits: 1 } });

			const counts = (await Promise.all([visit(), visit(), visit()])).map(({ count }) => count);
			expect(counts.toSorted((a, b) => a - b)).toEqual([0, 0, 1]);
			expect(await db.members.updateMany({ where: { userId: "u2" }, data: { role: "guest" } })).toEqual({ count: 2 });
			expect(await db.members.count({ where: { role: "guest" } })).toBe(2);
		});

		test("delete returns the row to only one of several calls", async () => {
			await seedAccounts();
			const remove = () => db.accounts.delete({ where: { provider: "google", providerAccountId: "1" } });

			const results = await Promise.all([remove(), remove(), remove()]);
			expect(results.filter((row) => row !== null)).toEqual([google]);
			expect(await db.accounts.findMany()).toEqual([github]);
			expect(await db.accounts.deleteMany({ where: { userId: "u1" } })).toEqual({ count: 1 });
		});

		test("transaction saves everything, and returns the result of the callback", async () => {
			const count = await ctx.transaction(async (tx) => {
				await tx.db.orgs.create({ data: { id: "a", name: "A", createdAt: CREATED_AT, members: { create: { userId: "u1", role: "owner" } } } });
				await Bun.sleep(5);
				await tx.db.members.create({ data: { organizationId: "a", userId: "u2", role: "member" } });
				return tx.db.members.count();
			});

			expect(count).toBe(2);
			expect(await db.orgs.findUnique({ where: { id: "a" }, include: { members: true } })).toMatchObject({ members: [{}, {}] });
		});

		test("transaction undoes everything when the callback or a query fails, and throws its error", async () => {
			const failure = new RangeError("from the plugin");
			const failing = ctx.transaction(async (tx) => {
				await tx.db.orgs.create({ data: { id: "a", name: "A", createdAt: CREATED_AT } });
				await Bun.sleep(5);
				await tx.db.orgs.create({ data: { id: "b", name: "B", createdAt: CREATED_AT } });
				throw failure;
			});
			expect(await failing.catch((error: unknown) => error)).toBe(failure);
			expect(await db.orgs.count()).toBe(0);

			await expectError(
				ctx.transaction(async (tx) => {
					await tx.db.orgs.create({ data: { id: "a", name: "A", createdAt: CREATED_AT } });
					await tx.db.orgs.create({ data: { id: "a", name: "A", createdAt: CREATED_AT } });
				}),
				{ code: "ADAPTER_ERROR", cause: { code: "UNIQUE_VIOLATION" } }
			);
			expect(await db.orgs.count()).toBe(0);
		});

		test("transaction does not undo what is done outside of it at the same time", async () => {
			const { adapter } = getDatabase();
			let started = () => {};
			const start = new Promise<void>((resolve) => {
				started = resolve;
			});
			const failing = ctx.transaction(async (tx) => {
				await tx.db.orgs.create({ data: { id: "a", name: "A", createdAt: CREATED_AT } });
				started();
				await Bun.sleep(20);
				throw new Error("undo");
			});
			await start;
			// PGlite and SQLite have a single connection, so these wait for the transaction
			const outside = Promise.all([
				adapter.tables.users.insert({ id: "u3", email: "u3@b.c" }),
				db.accounts.create({ data: google }),
				ctx.transaction((tx) => tx.db.orgs.create({ data: { id: "b", name: "B", createdAt: CREATED_AT } })),
			]);
			await expect(failing).rejects.toThrow("undo");
			await outside;

			expect(await adapter.tables.users.count({ column: "id", operator: "eq", value: "u3" })).toBe(1);
			expect(await db.accounts.count()).toBe(1);
			expect(ids(await db.orgs.findMany())).toEqual(["b"]);
		});

		test("createMany inserts any number of rows, all or none", async () => {
			const data = Array.from({ length: 5000 }, (_, i) => ({ id: `o${i}`, name: `Org ${i}`, createdAt: CREATED_AT }));

			expect(await db.orgs.createMany({ data })).toEqual({ count: 5000 });
			expect(await db.orgs.count()).toBe(5000);
			// Only the last one is a duplicate
			const more = [...data.map((row) => ({ ...row, id: `new-${row.id}` })), { id: "o0", name: "Duplicate", createdAt: CREATED_AT }];
			await expectError(db.orgs.createMany({ data: more }), { code: "ADAPTER_ERROR", cause: { code: "UNIQUE_VIOLATION" } });
			expect(await db.orgs.count()).toBe(5000);

			await db.members.createMany({ data: data.map(({ id }) => ({ organizationId: id, userId: "u1", role: "owner" })) });
			const orgs = await db.orgs.findMany({ select: { id: true }, include: { members: { select: { organizationId: true } } } });
			expect(orgs.every((org) => org.members.length === 1 && org.members[0]?.organizationId === org.id)).toBe(true);
		}, 30_000);

		test("transactions on the same rows at the same time all succeed", async () => {
			await db.orgs.create({ data: { id: "a", name: "A", createdAt: CREATED_AT } });
			const data = Array.from({ length: 30 }, (_, i) => ({ organizationId: "a", userId: `m${i}`, role: "member" }));

			await Promise.all(
				data.map((member) =>
					ctx.transaction(async (tx) => {
						await tx.db.members.create({ data: member });
						await Bun.sleep(1);
						await tx.db.orgs.updateMany({ where: { id: "a" }, data: { name: member.userId } });
					})
				)
			);

			expect(await db.members.count()).toBe(30);
		}, 30_000);

		test("only one of several transactions uses a row", async () => {
			await seedAccounts();
			const where = { provider: "google", providerAccountId: "1" } as const;
			const use = () =>
				ctx.transaction(async (tx) => {
					const used = await tx.db.accounts.delete({ where });
					await Bun.sleep(1);
					return used;
				});

			const results = await Promise.all([use(), use(), use(), use()]);
			expect(results.filter((row) => row !== null)).toHaveLength(1);
		});

		test("transactions cover users and sessions", async () => {
			const failing = ctx.transaction(async (tx) => {
				await tx.user.updateAttributes("u1", { email: "changed@b.c" });
				expect((await tx.user.raw.get("u1"))?.email).toBe("changed@b.c");
				await tx.db.accounts.create({ data: google });
				await tx.transaction((nested) => nested.db.accounts.create({ data: github }));
				throw new RangeError("undo");
			});

			await expect(failing).rejects.toThrow(RangeError);
			expect((await ctx.user.raw.get("u1"))?.email).toBe("u1@b.c");
			expect(await db.accounts.count()).toBe(0);
		});

		test("reports a failed query", async () => {
			const { db } = new Nyx({ adapter: getDatabase().missingAdapter, session, user, plugins: [onlyAccounts()] }).auth.onlyAccounts;

			await expectError(db.accounts.findMany(), { code: "ADAPTER_ERROR", cause: { code: "DATABASE_ERROR", operation: "accounts.find" } });
		});
	});
}
