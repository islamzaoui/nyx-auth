import { describe, expect, expectTypeOf, test } from "bun:test";

import type {
	Adapter,
	AdapterTables,
	Attributes,
	DatabaseClient,
	DatabaseTable,
	NyxPlugin,
	PluginContext,
	SessionColumns,
	UserColumns,
} from "../../src";
import { Nyx, NyxError, NyxPluginError } from "../../src";
import { MemoryTables } from "../utils/memory-tables";
import { MockAdapter } from "../utils/mock-adapter";

const session = { mapSessionAttributes: () => ({}) };
const user = { mapUserAttributes: () => ({}) };

/** Gives the test the context its plugin received. */
function spy(): NyxPlugin<"spy", { ctx: PluginContext }> {
	return { id: "spy", init: (ctx) => ({ ctx }) };
}

function ping<const Id extends string>(id: Id): NyxPlugin<Id, { ping(): string }> {
	return { id, init: () => ({ ping: () => id }) };
}

/** Gives the test the database its context has. */
function withAccounts<const Table extends string>(
	table: Table
): NyxPlugin<"accounts", { db: AccountsDatabase; ctx: AccountsContext }, { tables: AccountsTables<Table> }> {
	return { id: "accounts", tables: { accounts: { name: table } }, init: (ctx) => ({ db: ctx.db, ctx }) };
}

type AccountsTables<Table extends string> = { accounts: DatabaseTable<Table, { provider: string }> };
type AccountsContext = PluginContext<{ tables: AccountsTables<string> }>;
type AccountsDatabase = DatabaseClient<AccountsTables<string>>;

describe("nyx.auth", () => {
	test("has the API of each plugin under its id", () => {
		const nyx = new Nyx({ adapter: new MockAdapter(), session, user, plugins: [ping("first"), ping("second")] });

		expect(Object.keys(nyx.auth)).toEqual(["first", "second"]);
		expect(nyx.auth.first.ping()).toBe("first");
		expect(nyx.auth.second.ping()).toBe("second");
	});

	test("is empty without plugins", () => {
		expect(new Nyx({ adapter: new MockAdapter(), session, user }).auth).toEqual({});
	});

	test("rejects two plugins with the same id", () => {
		const create = () => new Nyx({ adapter: new MockAdapter(), session, user, plugins: [ping("same"), ping("same")] });
		const cause = new NyxPluginError({ plugin: "same", code: "DUPLICATE_ID", message: 'More than one plugin has the id "same"' });

		expect(create).toThrow(new NyxError({ code: "PLUGIN_ERROR", cause }));
		try {
			create();
		} catch (error) {
			expect(error).toMatchObject({ code: "PLUGIN_ERROR", cause: { name: "NyxPluginError", plugin: "same", code: "DUPLICATE_ID" } });
		}
	});
});

describe("PluginContext", () => {
	function setup() {
		const adapter = new MockAdapter({ users: [{ id: "user-1", attributes: { email: "a@b.c", passwordHash: "hash" } }] });
		const nyx = new Nyx({ adapter, session, user, plugins: [spy()] });
		return { adapter, nyx, ctx: nyx.auth.spy.ctx };
	}

	test("reads and updates users", async () => {
		const { ctx, adapter } = setup();
		const expected = { id: "user-1", email: "a@b.c", passwordHash: "hash" };

		expect(await ctx.user.raw.get("user-1")).toEqual(expected);
		expect(await ctx.user.raw.findUnique("email", "a@b.c")).toEqual(expected);
		await ctx.user.updateAttributes("user-1", { emailVerified: true });
		expect(adapter.users.get("user-1")?.attributes.emailVerified).toBe(true);
	});

	test("reads, updates and invalidates sessions", async () => {
		const { ctx, nyx, adapter } = setup();
		const { token, value } = await nyx.session.create("user-1", {});
		await nyx.session.create("user-1", {});

		expect(await ctx.session.validateToken(token)).toMatchObject({ id: value.id, user: { id: "user-1" } });
		await ctx.session.updateAttributes(value.id, { organizationId: "org-1" });
		expect(adapter.sessions.get(value.id)?.attributes.organizationId).toBe("org-1");
		expect(await ctx.session.invalidate(value.id)).toBe(true);
		expect(await ctx.session.invalidateAll("user-1")).toBe(true);
		expect(adapter.sessions.size).toBe(0);
	});

	function setupAccounts() {
		const adapter = new MockAdapter({ users: [{ id: "user-1", attributes: { email: "a@b.c" } }] });
		const memory = new MemoryTables({ oauth: { defaults: { provider: null }, uniqueKeys: [["provider"]] } });
		const tables = { ...adapter.tables, ...memory.tables } as unknown as AdapterTables<
			{ sessions: Attributes<SessionColumns>; users: Attributes<UserColumns> } & { oauth: Attributes<{ provider: string }> }
		>;
		const nyx = new Nyx({ adapter: { tables }, session, user, plugins: [withAccounts("oauth")] });
		return { adapter, memory, nyx, ...nyx.auth.accounts };
	}

	test("queries the adapter's tables, with NyxErrors", async () => {
		const { db, memory } = setupAccounts();
		const row = { provider: "google" };

		expect(await db.accounts.create({ data: row })).toEqual(row);
		expect(await db.accounts.findUnique({ where: row })).toEqual(row);
		expect(memory.calls).toEqual(["oauth.insert", "oauth.find"]);
		expect(await db.accounts.create({ data: row }).catch((error: unknown) => error)).toMatchObject({
			name: "NyxError",
			code: "ADAPTER_ERROR",
			cause: { name: "AdapterError", code: "UNIQUE_VIOLATION" },
		});
	});

	test("undoes every change when a transaction fails, without transactions in the adapter", async () => {
		const { ctx, db, memory, adapter, nyx } = setupAccounts();
		await db.accounts.createMany({ data: [{ provider: "a" }, { provider: "b" }] });
		const { value } = await nyx.session.create("user-1", {});
		const before = structuredClone({ oauth: memory.rows.oauth, ...adapter.rows });

		const failure = new RangeError("from the plugin");
		const failing = ctx.transaction(async (tx) => {
			await tx.db.accounts.create({ data: { provider: "c" } });
			await tx.db.accounts.createMany({ data: [{ provider: "d" }, { provider: "e" }] });
			await tx.db.accounts.updateMany({ where: { provider: "a" }, data: { provider: "f" } });
			await tx.db.accounts.deleteMany({ where: { provider: { in: ["b", "d", "f"] } } });
			await tx.user.updateAttributes("user-1", { email: "new@b.c" });
			expect(await tx.session.invalidate(value.id)).toBe(true);
			expect((await tx.db.accounts.findMany()).map((row) => row.provider)).toEqual(["c", "e"]);
			throw failure;
		});

		expect(await failing.catch((error: unknown) => error)).toBe(failure);
		const byProvider = (rows: Record<string, unknown>[]) => rows.toSorted((a, b) => String(a.provider).localeCompare(String(b.provider)));
		expect({ oauth: byProvider(memory.rows.oauth), ...adapter.rows }).toEqual(before);
	});

	test("nyx.transaction covers users, sessions and plugins", async () => {
		const { nyx, memory, adapter } = setupAccounts();
		const signUp = (provider: string) =>
			nyx.transaction(async (tx) => {
				const created = await tx.user.create({});
				await tx.auth.accounts.db.accounts.create({ data: { provider } });
				return tx.session.create(created.id, {});
			});

		const { token } = await signUp("google");
		expect(await nyx.session.validateToken(token)).not.toBeNull();
		expect(await signUp("google").catch((error: unknown) => error)).toMatchObject({ code: "ADAPTER_ERROR", cause: { code: "UNIQUE_VIOLATION" } });
		expect([adapter.users.size, adapter.sessions.size, memory.rows.oauth.length]).toEqual([2, 1, 1]);
	});

	test("rejects a table the adapter does not have", () => {
		for (const name of ["accounts", "toString"]) {
			// @ts-expect-error -- the adapter has no additional tables
			const create = () => new Nyx({ adapter: new MockAdapter(), session, user, plugins: [withAccounts(name)] });

			expect(create).toThrow(NyxError);
			try {
				create();
			} catch (error) {
				expect(error).toMatchObject({ code: "PLUGIN_ERROR", cause: { plugin: "accounts", code: "MISSING_TABLE" } });
			}
		}
	});

	test("rejects a plugin that uses the users or sessions table directly", () => {
		// @ts-expect-error -- not a table for plugins
		const create = () => new Nyx({ adapter: new MockAdapter(), session, user, plugins: [withAccounts("users")] });

		expect(create).toThrow(NyxError);
	});

	test("can't create users or sessions", () => {
		const { ctx } = setup();

		expect(Object.keys(ctx.user)).toEqual(["raw", "updateAttributes"]);
		expect(Object.keys(ctx.session)).toEqual(["validateToken", "updateAttributes", "invalidate", "invalidateAll"]);
	});

	test("has a logger that never throws", () => {
		const fail = () => {
			throw new Error("logger failed");
		};
		const nyx = new Nyx({ adapter: new MockAdapter(), logger: { debug: fail, warn: fail }, session, user, plugins: [spy()] });

		expect(() => nyx.auth.spy.ctx.logger.debug("message")).not.toThrow();
	});

	test("throws the NyxErrors of the user API", async () => {
		const error = await setup()
			.ctx.user.raw.findUnique("passwordHash", "hash")
			.catch((error: unknown) => error);

		expect(NyxError.is("FIELD_NOT_UNIQUE", error)).toBe(true);
	});
});

test("NyxPluginError describes the failure of a plugin", () => {
	const cause = new Error("reason");
	const error = new NyxPluginError({ plugin: "otp", code: "STORE_FAILED", cause });

	expect(error).toMatchObject({
		name: "NyxPluginError",
		plugin: "otp",
		code: "STORE_FAILED",
		message: 'Plugin "otp" failed with STORE_FAILED',
		cause,
	});
	expect(new NyxPluginError({ plugin: "otp", code: "STORE_FAILED", message: "custom" }).message).toBe("custom");
});

// These are checked by `bun check`: the functions are never called.

type AdapterOf<Session extends object, User extends object, Others extends Record<string, Attributes> = Record<never, never>> = Adapter<
	{ sessions: Attributes<SessionColumns & Session>; users: Attributes<UserColumns & User> } & Others
>;
type TestAdapter = AdapterOf<{ activeOrganizationId: string | null }, { email: string; username: string | null; age: number }>;

function byField<const Field extends string>(
	field: Field
): NyxPlugin<"byField", { find(field: Field): void }, { user: Record<Field, string | null> }> {
	return { id: "byField", init: (ctx) => ({ find: () => ctx.logger.debug(field) }) };
}

function organization(): NyxPlugin<"organization", { activate(): Promise<number> }, { session: { activeOrganizationId: string | null } }> {
	return { id: "organization", init: () => ({ activate: async () => 1 }) };
}

function provider<const Id extends string>(id: Id) {
	return { id };
}

function oauth<const Providers extends readonly { id: string }[]>(options: {
	providers: Providers;
}): NyxPlugin<"oauth", { readonly [P in Providers[number] as P["id"]]: { url(): URL } }> {
	return { id: "oauth", init: () => Object.fromEntries(options.providers.map(({ id }) => [id, { url: () => new URL("https://a.b") }])) as never };
}

describe("types", () => {
	test("infers everything from the options", () => {
		(adapter: TestAdapter) => {
			const nyx = new Nyx({
				plugins: [byField("username"), organization(), oauth({ providers: [provider("facebook"), provider("google")] })],
				adapter,
				session: {
					mapSessionAttributes: (attributes) => {
						expectTypeOf(attributes).toEqualTypeOf<{ activeOrganizationId: string | null }>();
						return {};
					},
				},
				user: {
					normalize: {
						username: (username) => {
							expectTypeOf(username).toEqualTypeOf<string>();
							return username.trim();
						},
					},
					mapUserAttributes: ({ email }) => ({ email }),
				},
			});

			expectTypeOf<keyof typeof nyx.auth>().toEqualTypeOf<"byField" | "organization" | "oauth">();
			expectTypeOf(nyx.auth.byField.find).parameter(0).toEqualTypeOf<"username">();
			expectTypeOf(nyx.auth.organization.activate).returns.resolves.toEqualTypeOf<number>();
			expectTypeOf<keyof typeof nyx.auth.oauth>().toEqualTypeOf<"facebook" | "google">();
			// The other inferred types are not affected
			expectTypeOf(nyx.user.get).returns.resolves.toEqualTypeOf<({ email: string } & { id: string }) | null>();
			// @ts-expect-error -- not installed
			nyx.auth.password;
		};
	});

	test("nyx.auth has no keys without plugins", () => {
		(adapter: TestAdapter) => {
			const nyx = new Nyx({ adapter, session, user });
			expectTypeOf<keyof typeof nyx.auth>().toEqualTypeOf<never>();
		};
	});

	test("rejects plugins whose columns are missing", () => {
		(adapter: TestAdapter, noOrganizations: AdapterOf<{ ip: string }, { email: string }>) => {
			new Nyx({ adapter, session, user, plugins: [byField("email")] });
			// @ts-expect-error -- not a column
			new Nyx({ adapter, session, user, plugins: [byField("phone")] });
			// @ts-expect-error -- a column of another type
			new Nyx({ adapter, session, user, plugins: [byField("age")] });
			// @ts-expect-error -- not a column of the sessions table
			new Nyx({ adapter: noOrganizations, session, user, plugins: [organization()] });
			// @ts-expect-error -- only the second plugin is invalid
			new Nyx({ adapter, session, user, plugins: [organization(), byField("phone")] });
		};
	});

	test("rejects plugins whose tables are missing or don't match", () => {
		type WithTable<Table extends Attributes> = AdapterOf<object, object, { accounts: Table }>;
		(
			valid: WithTable<Attributes<{ provider: string; label: string | null }, { provider: string; label?: string | null }>>,
			missingColumn: WithTable<Attributes<{ other: string }>>,
			otherType: WithTable<Attributes<{ provider: number }>>,
			extraColumn: WithTable<Attributes<{ provider: string; label: string }>>,
			readOnlyColumn: WithTable<Attributes<{ provider: string }, { label?: string }>>
		) => {
			new Nyx({ adapter: valid, session, user, plugins: [withAccounts("accounts")] });
			// @ts-expect-error -- no such table
			new Nyx({ adapter: valid, session, user, plugins: [withAccounts("other")] });
			// @ts-expect-error -- the plugin reads `provider`
			new Nyx({ adapter: missingColumn, session, user, plugins: [withAccounts("accounts")] });
			// @ts-expect-error -- `provider` has another type
			new Nyx({ adapter: otherType, session, user, plugins: [withAccounts("accounts")] });
			// @ts-expect-error -- the plugin doesn't write `label`, which is required
			new Nyx({ adapter: extraColumn, session, user, plugins: [withAccounts("accounts")] });
			// @ts-expect-error -- `provider` can't be written
			new Nyx({ adapter: readOnlyColumn, session, user, plugins: [withAccounts("accounts")] });
		};
	});

	test("types the required columns in the context", () => {
		(): NyxPlugin<"verified", object, { user: { verified: boolean } }> => ({
			id: "verified",
			init: (ctx) => {
				async () => {
					const found = await ctx.user.raw.get("user-1");
					expectTypeOf(found?.verified).toEqualTypeOf<boolean | undefined>();
					expectTypeOf(found?.other).toEqualTypeOf<unknown>();
					// @ts-expect-error -- wrong type
					await ctx.user.updateAttributes("user-1", { verified: "yes" });
				};
				return {};
			},
		});
	});

	test("normalize only accepts user attributes, and keeps their type", () => {
		(adapter: TestAdapter) => {
			// @ts-expect-error -- not a column
			new Nyx({ adapter, session, user: { ...user, normalize: { phone: (phone: string) => phone } } });
			// @ts-expect-error -- wrong type
			new Nyx({ adapter, session, user: { ...user, normalize: { email: () => 1 } } });
		};
	});
});
