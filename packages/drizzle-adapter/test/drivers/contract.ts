import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";

import type { Adapter, AdapterCondition, AdapterQuery, Attributes, SessionColumns } from "@nyx-auth/core";
import { AdapterError, Nyx, NyxError, TimeSpan } from "@nyx-auth/core";

import { type PluginTestTables, testPluginDatabase } from "./plugin-database";

type BaseTables = {
	sessions: Attributes<SessionColumns & { ipAddress: string | null }, SessionColumns & { ipAddress?: string | null | undefined }>;
	users: Attributes<
		{ id: string; email: string; name: string | null; role: string },
		{ id: string; email: string; name?: string | null | undefined; role?: string | undefined }
	>;
};

/** The adapter every driver must infer from its own version of the test tables. */
export type TestAdapter<Tables extends Record<string, Attributes> = Record<never, never>> = Adapter<BaseTables & Tables>;

/** Adapters over one database. They share the `users` table and differ in their sessions table. */
export interface TestDatabase {
	/** Sessions reference users with `ON DELETE CASCADE`, the recommended setup. */
	adapter: TestAdapter<PluginTestTables>;
	/** Sessions reference users without cascading, so they block deleting their user. */
	restrictAdapter: TestAdapter;
	/** Sessions have no foreign key, so they can outlive their user. */
	orphanAdapter: TestAdapter;
	/** `secretHash` is a text column, a misconfiguration. */
	textHashAdapter: TestAdapter;
	/** Neither table exists, so every query fails. */
	missingAdapter: TestAdapter<Pick<PluginTestTables, "accounts">>;
	/** Deletes all rows. */
	reset(): Promise<void>;
	close(): Promise<void>;
}

const START = new Date("2026-01-01T00:00:00.123Z");
const HOUR_MS = 60 * 60 * 1000;
// Covers bytes that a text encoding would corrupt, such as 0x00 and 0xff
const SECRET_HASH = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 255) % 256);

function after(ms: number) {
	return new Date(START.getTime() + ms);
}

function sessionRow(id: string, userId: string, lastVerifiedAt = START) {
	return { id, userId, secretHash: SECRET_HASH, createdAt: START, lastVerifiedAt, ipAddress: "1.2.3.4" };
}

function equals(column: string, value: unknown): AdapterCondition {
	return { column, operator: "eq", value };
}

/** A session with its user, as `validateToken` reads it. */
function sessionWithUser(id: string): AdapterQuery {
	return {
		where: equals("id", id),
		columns: ["id", "userId", "secretHash", "createdAt", "lastVerifiedAt", "ipAddress"],
		joins: [{ as: "$user", table: "users", column: "userId", references: "id", columns: ["id", "email", "name", "role"] }],
		limit: 1,
	};
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
	return promise.then(
		() => {
			throw new Error("Expected the promise to reject");
		},
		(error: unknown) => error
	);
}

async function expectAdapterError(promise: Promise<unknown>, operation: string, code: string) {
	const error = await rejection(promise);
	expect(error).toBeInstanceOf(AdapterError);
	expect(error).toMatchObject({ operation, code });
	expect(error).toHaveProperty("cause", expect.any(Error));
}

/**
 * Runs the behavior every driver must share against a real database.
 *
 * @param options.abortsOnError - Whether a failed query makes the database undo the whole transaction.
 */
export function testDriver(name: string, open: () => Promise<TestDatabase>, options: { skip?: boolean; abortsOnError?: boolean } = {}) {
	describe.skipIf(options.skip ?? false)(`${name} driver`, () => {
		let database: TestDatabase;
		let adapter: TestDatabase["adapter"];

		beforeAll(async () => {
			database = await open();
			adapter = database.adapter;
		}, 60_000);

		beforeEach(() => database.reset());

		afterAll(() => database?.close());

		async function insertUser(id: string) {
			return adapter.tables.users.insert({ id, email: `${id}@example.com` });
		}

		async function findUser(id: string) {
			const [user] = await adapter.tables.users.find({ where: equals("id", id), columns: ["id", "email", "name", "role"] });
			return user;
		}

		async function findSession(id: string) {
			const [session] = await adapter.tables.sessions.find(sessionWithUser(id));
			return session;
		}

		testPluginDatabase(() => database);

		describe("users", () => {
			test("insert returns the stored row, including column defaults", async () => {
				const user = await insertUser("u1");

				expect(user).toEqual({ id: "u1", email: "u1@example.com", name: null, role: "member" });
				expect(await findUser("u1")).toEqual(user);
			});

			test("insert reports a duplicate id or unique attribute", async () => {
				await insertUser("u1");
				const { users } = adapter.tables;

				await expectAdapterError(users.insert({ id: "u1", email: "other@b.c" }), "users.insert", "UNIQUE_VIOLATION");
				await expectAdapterError(users.insert({ id: "u2", email: "u1@example.com" }), "users.insert", "UNIQUE_VIOLATION");
				expect(await findUser("u2")).toBeUndefined();
			});

			test("stores parameters verbatim", async () => {
				const id = `'; DROP TABLE users; -- "\\ é 🔑`;
				await adapter.tables.users.insert({ id, email: "a@b.c", name: id });

				expect((await findUser(id))?.name).toBe(id);
			});

			test("update reports a unique attribute taken by another user", async () => {
				await insertUser("u1");
				await insertUser("u2");

				const update = adapter.tables.users.update(equals("id", "u2"), { email: "u1@example.com" });
				await expectAdapterError(update, "users.update", "UNIQUE_VIOLATION");
			});

			test("delete deletes only that user and cascades to its sessions", async () => {
				await insertUser("u1");
				await insertUser("u2");
				await adapter.tables.sessions.insertMany([sessionRow("s1", "u1"), sessionRow("s2", "u2")]);

				expect(await adapter.tables.users.delete(equals("id", "u1"))).toBe(1);
				expect(await adapter.tables.users.delete(equals("id", "missing"))).toBe(0);

				expect(await adapter.tables.users.find({ columns: ["id"] })).toEqual([{ id: "u2" }]);
				expect(await adapter.tables.sessions.find({ columns: ["id"] })).toEqual([{ id: "s2" }]);
			});

			test("delete reports a user that is still referenced", async () => {
				await insertUser("u1");
				const { sessions, users } = database.restrictAdapter.tables;
				await sessions.insert(sessionRow("s1", "u1"));

				await expectAdapterError(users.delete(equals("id", "u1")), "users.delete", "FOREIGN_KEY_VIOLATION");
				expect(await findUser("u1")).toBeDefined();
			});
		});

		describe("sessions", () => {
			beforeEach(async () => {
				await insertUser("u1");
				await insertUser("u2");
			});

			test("insert returns the stored row with exact dates and secret hash", async () => {
				const row = sessionRow("s1", "u1", after(1));
				const inserted = await adapter.tables.sessions.insert(row);
				const found = await findSession("s1");

				for (const session of [inserted, found]) {
					expect(session?.secretHash).toBeInstanceOf(Uint8Array);
					// Drivers may return a Buffer, which never equals a plain Uint8Array
					expect({ ...session, secretHash: Uint8Array.from(session?.secretHash ?? []) }).toMatchObject(row);
				}
			});

			test("insert reports a duplicate id and an unknown user", async () => {
				const { sessions } = adapter.tables;
				await sessions.insert(sessionRow("s1", "u1"));

				await expectAdapterError(sessions.insert(sessionRow("s1", "u2")), "sessions.insert", "UNIQUE_VIOLATION");
				await expectAdapterError(sessions.insert(sessionRow("s2", "missing")), "sessions.insert", "FOREIGN_KEY_VIOLATION");
				expect((await findSession("s1"))?.userId).toBe("u1");
			});

			test("concurrent inserts each return their own row", async () => {
				const ids = Array.from({ length: 20 }, (_, i) => `s${i}`);

				const sessions = await Promise.all(ids.map((id) => adapter.tables.sessions.insert(sessionRow(id, "u1"))));

				expect(sessions.map((session) => session.id)).toEqual(ids);
			});

			test("find joins the session with its own user", async () => {
				await adapter.tables.sessions.insertMany([sessionRow("s1", "u1"), sessionRow("s2", "u2")]);

				expect(await findSession("s2")).toMatchObject({
					id: "s2",
					userId: "u2",
					ipAddress: "1.2.3.4",
					$user: { id: "u2", email: "u2@example.com", name: null, role: "member" },
				});
				expect(await findSession("missing")).toBeUndefined();
			});

			test("find joins null when the user is missing", async () => {
				const { sessions } = database.orphanAdapter.tables;
				await sessions.insert(sessionRow("orphan", "missing"));

				expect(await sessions.find(sessionWithUser("orphan"))).toMatchObject([{ id: "orphan", $user: null }]);
			});

			test("compares dates to the millisecond", async () => {
				const { sessions } = adapter.tables;
				await sessions.insertMany([sessionRow("before", "u1", after(-1)), sessionRow("at", "u2", START), sessionRow("after", "u1", after(1))]);

				expect(await sessions.delete({ column: "lastVerifiedAt", operator: "lte", value: START })).toBe(2);
				expect(await sessions.find({ columns: ["id"] })).toEqual([{ id: "after" }]);
			});
		});

		test("queries of the same shape use their own values", async () => {
			const { users } = adapter.tables;
			for (const id of ["u1", "u2", "u3"]) await insertUser(id);
			await users.update(equals("id", "u3"), { name: "Ada" });
			const find = async (where: AdapterCondition, limit?: number, offset?: number) => {
				const rows = await users.find({ where, columns: ["id"], orderBy: [{ column: "id", direction: "asc" }], limit, offset });
				return rows.map(({ id }) => id);
			};
			const either = (a: string, b: string): AdapterCondition => ({ or: [equals("id", a), { and: [equals("email", b), equals("role", "member")] }] });

			for (let i = 0; i < 2; i++) {
				expect(await Promise.all(["u1", "u2", "missing"].map((id) => find(equals("id", id))))).toEqual([["u1"], ["u2"], []]);
				expect(await find(either("u1", "u2@example.com"))).toEqual(["u1", "u2"]);
				expect(await find(either("u2", "u3@example.com"))).toEqual(["u2", "u3"]);
				expect(await find({ not: equals("id", "u2") })).toEqual(["u1", "u3"]);
				expect(await find(equals("name", null))).toEqual(["u1", "u2"]);
				expect(await find(equals("name", "Ada"))).toEqual(["u3"]);
				expect(await find({ column: "id", operator: "in", value: ["u1", "u3"] })).toEqual(["u1", "u3"]);
				expect(await find({ column: "id", operator: "in", value: ["u2"] })).toEqual(["u2"]);
				expect(await find({ column: "id", operator: "gte", value: "u1" }, 1)).toEqual(["u1"]);
				expect(await find({ column: "id", operator: "gte", value: "u1" }, 1, 1)).toEqual(["u2"]);
			}
			const at = (lastVerifiedAt: Date) => adapter.tables.sessions.find({ where: equals("lastVerifiedAt", lastVerifiedAt), columns: ["id"] });
			await adapter.tables.sessions.insertMany([sessionRow("s1", "u1", after(1)), sessionRow("s2", "u1", after(2))]);
			expect([await at(after(1)), await at(after(2)), await at(after(3))]).toEqual([[{ id: "s1" }], [{ id: "s2" }], []]);
		});

		test("wraps failed queries in an AdapterError", async () => {
			const { users, sessions } = database.missingAdapter.tables;
			const where = equals("id", "1");
			const operations = {
				"users.insert": () => users.insert({ id: "u1", email: "a@b.c" }),
				"users.insertMany": () => users.insertMany([{ id: "u1", email: "a@b.c" }]),
				"users.update": () => users.update(where, { role: "admin" }),
				"users.delete": () => users.delete(where),
				"users.count": () => users.count(),
				"sessions.find": () => sessions.find(sessionWithUser("s1")),
			};

			for (const [operation, run] of Object.entries(operations)) await expectAdapterError(run(), operation, "DATABASE_ERROR");
		});

		describe("through Nyx", () => {
			beforeEach(() => {
				setSystemTime(START);
			});

			afterEach(() => {
				setSystemTime();
			});

			function createNyx() {
				return new Nyx({
					adapter,
					session: {
						inactivityTimeout: new TimeSpan(2, "h"),
						activityCheckInterval: new TimeSpan(1, "h"),
						mapSessionAttributes: ({ ipAddress }) => ({ ipAddress }),
					},
					user: { mapUserAttributes: ({ email }) => ({ email }) },
				});
			}

			test("creates, refreshes and expires a session", async () => {
				const nyx = createNyx();
				const user = await nyx.user.create({ email: "a@b.c" });
				const { token, value } = await nyx.session.create(user.id, { ipAddress: "1.2.3.4" });

				expect(value).toEqual({ id: value.id, createdAt: START, lastVerifiedAt: START, ipAddress: "1.2.3.4", user });
				expect(await nyx.session.validateToken(token)).toEqual(value);
				const [id, secret = ""] = token.split(".");
				expect(await nyx.session.validateToken(`${id}.${secret.replace(/./g, "a")}`)).toBeNull();

				setSystemTime(after(1.5 * HOUR_MS));
				expect(await nyx.session.validateToken(token)).not.toBeNull();
				expect((await findSession(value.id))?.lastVerifiedAt).toEqual(after(1.5 * HOUR_MS));

				// Past the timeout since creation, but not since the refresh
				setSystemTime(after(3 * HOUR_MS));
				expect(await nyx.session.validateToken(token)).not.toBeNull();

				setSystemTime(after(6 * HOUR_MS));
				expect(await nyx.session.validateToken(token)).toBeNull();
				expect(await findSession(value.id)).toBeUndefined();
			});

			test("translates constraint violations into NyxError codes", async () => {
				const nyx = createNyx();
				const user = await nyx.user.create({ email: "a@b.c" });
				await database.restrictAdapter.tables.sessions.insert(sessionRow("s1", user.id));

				expect(NyxError.is("USER_ALREADY_EXISTS", await rejection(nyx.user.create({ email: "a@b.c" })))).toBe(true);
				expect(NyxError.is("USER_NOT_FOUND", await rejection(nyx.session.create("missing", {})))).toBe(true);
				expect(NyxError.is("USER_IN_USE", await rejection(nyx.user.delete(user.id)))).toBe(true);
			});

			test("deleting a user that is still referenced keeps their sessions", async () => {
				const nyx = createNyx();
				const user = await nyx.user.create({ email: "a@b.c" });
				const { token } = await nyx.session.create(user.id, {});
				await database.restrictAdapter.tables.sessions.insert(sessionRow("s1", user.id));

				await rejection(nyx.user.delete(user.id));
				expect(await nyx.session.validateToken(token)).not.toBeNull();
			});

			test("finds users by unique columns only, and updates the given attributes only", async () => {
				const nyx = createNyx();
				const user = await nyx.user.create({ email: "a@b.c", name: "Ada" });

				expect(await nyx.user.findUnique("email", "a@b.c")).toEqual(user);
				expect(NyxError.is("FIELD_NOT_UNIQUE", await rejection(nyx.user.findUnique("role", "member")))).toBe(true);
				await nyx.user.updateAttributes(user.id, { role: "admin", name: undefined });
				expect(await nyx.user.raw.get(user.id)).toEqual({ id: user.id, email: "a@b.c", name: "Ada", role: "admin" });
			});

			test("rejects the token of a session without a user, or whose secret hash is stored as text", async () => {
				const mappers = { session: { mapSessionAttributes: () => ({}) }, user: { mapUserAttributes: () => ({}) } };
				const { id } = await createNyx().user.create({ email: "a@b.c" });

				const orphan = new Nyx({ adapter: database.orphanAdapter, ...mappers });
				const { token } = await orphan.session.create(id, {});
				expect(await orphan.session.validateToken(token)).not.toBeNull();
				await adapter.tables.users.delete(equals("id", id));
				expect(await orphan.session.validateToken(token)).toBeNull();

				await insertUser("u1");
				const secretHash: unknown = "c2VjcmV0";
				const sessionId = "a".repeat(32);
				await database.textHashAdapter.tables.sessions.insert({ ...sessionRow(sessionId, "u1"), secretHash: secretHash as Uint8Array });
				const textHash = new Nyx({ adapter: database.textHashAdapter, ...mappers });
				expect(await textHash.session.validateToken(`${sessionId}.${"b".repeat(32)}`)).toBeNull();
			});

			test("nyx.transaction saves users and sessions together, or not at all", async () => {
				const nyx = createNyx();
				const { token, value } = await nyx.transaction(async (tx) => {
					const user = await tx.user.create({ email: "a@b.c" });
					return tx.session.create(user.id, {});
				});
				expect(await nyx.session.validateToken(token)).toEqual(value);

				const failing = nyx.transaction(async (tx) => {
					const user = await tx.user.create({ email: "other@b.c" });
					await tx.session.create(user.id, {});
					await tx.session.invalidateAll(value.user.id);
					await tx.user.create({ email: "a@b.c" });
				});
				expect(NyxError.is("USER_ALREADY_EXISTS", await rejection(failing))).toBe(true);
				expect(await nyx.user.findUnique("email", "other@b.c")).toBeNull();
				expect(await nyx.session.validateToken(token)).toEqual(value);
			});

			test("nyx.transaction never resolves without saving, even if the callback handles a failed query", async () => {
				const nyx = createNyx();
				await nyx.user.create({ email: "a@b.c" });
				const transaction = nyx.transaction(async (tx) => {
					await tx.user.create({ email: "other@b.c" });
					await rejection(tx.user.create({ email: "a@b.c" }));
				});

				if (options.abortsOnError) {
					expect(await rejection(transaction)).toMatchObject({ code: "ADAPTER_ERROR", cause: { code: "UNIQUE_VIOLATION" } });
				} else {
					await transaction;
				}
				expect((await nyx.user.findUnique("email", "other@b.c")) === null).toBe(options.abortsOnError ?? false);
			});

			test("reports a user that is deleted while their session is created, but not other failed references", async () => {
				const nyx = createNyx();
				const { id } = await nyx.user.create({ email: "a@b.c" });
				const { users, sessions } = adapter.tables;
				const createSession = (insert: typeof sessions.insert) => {
					const racing: typeof adapter = { ...adapter, tables: { ...adapter.tables, sessions: { ...sessions, insert } } };
					const mappers = { session: { mapSessionAttributes: () => ({}) }, user: { mapUserAttributes: () => ({}) } };
					return rejection(new Nyx({ adapter: racing, ...mappers }).session.create(id, {}));
				};

				const cause = new AdapterError({ operation: "sessions.insert", code: "FOREIGN_KEY_VIOLATION", cause: new Error("another column") });
				expect(await createSession(() => Promise.reject(cause))).toMatchObject({ code: "ADAPTER_ERROR", cause });

				const deleted = await createSession(async (row) => {
					await users.delete(equals("id", id));
					return sessions.insert(row);
				});
				expect(deleted).toMatchObject({ code: "USER_NOT_FOUND" });
			});

			test("reports whether sessions were invalidated", async () => {
				const nyx = createNyx();
				const user = await nyx.user.create({ email: "a@b.c" });
				const { value } = await nyx.session.create(user.id, {});
				await nyx.session.create(user.id, {});

				expect(await nyx.session.invalidate(value.id)).toBe(true);
				expect(await nyx.session.invalidate(value.id)).toBe(false);
				expect(await nyx.session.invalidateAll(user.id)).toBe(true);
				expect(await nyx.session.invalidateAll(user.id)).toBe(false);
			});
		});
	});
}
