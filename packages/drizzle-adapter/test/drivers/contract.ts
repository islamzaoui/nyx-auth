import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";

import type { Adapter, Attributes } from "@nyx-auth/core";
import { AdapterError, Nyx, NyxError, TimeSpan } from "@nyx-auth/core";

/** The adapter every driver must infer from its own version of the test tables. */
export type TestAdapter = Adapter<
	Attributes<{ ipAddress: string | null }, { ipAddress?: string | null | undefined }>,
	Attributes<{ email: string; name: string | null; role: string }, { email: string; name?: string | null | undefined; role?: string | undefined }>
>;

/** Adapters over one database. They share the `users` table and differ in their sessions table. */
export interface TestDatabase {
	/** Sessions reference users with `ON DELETE CASCADE`, the recommended setup. */
	adapter: TestAdapter;
	/** Sessions reference users without cascading, so they block deleting their user. */
	restrictAdapter: TestAdapter;
	/** Sessions have no foreign key, so they can outlive their user. */
	orphanAdapter: TestAdapter;
	/** `secretHash` is a text column, a misconfiguration. */
	textHashAdapter: TestAdapter;
	/** Neither table exists, so every query fails. */
	missingAdapter: TestAdapter;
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
	return { id, userId, secretHash: SECRET_HASH, createdAt: START, lastVerifiedAt, attributes: { ipAddress: "1.2.3.4" } };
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

/** Runs the behavior every driver must share against a real database. */
export function testDriver(name: string, open: () => Promise<TestDatabase>, options: { skip?: boolean } = {}) {
	describe.skipIf(options.skip ?? false)(`${name} driver`, () => {
		let database: TestDatabase;
		let adapter: TestAdapter;

		beforeAll(async () => {
			database = await open();
			adapter = database.adapter;
		}, 60_000);

		beforeEach(() => database.reset());

		afterAll(() => database?.close());

		async function insertUser(id: string) {
			return adapter.insertUser({ id, attributes: { email: `${id}@example.com` } });
		}

		describe("users", () => {
			test("insertUser returns the stored row, including column defaults", async () => {
				const user = await insertUser("u1");

				expect(user).toEqual({ id: "u1", attributes: { email: "u1@example.com", name: null, role: "member" } });
				expect(await adapter.findUserById("u1")).toEqual(user);
			});

			test("insertUser ignores a reserved id and undefined values in the attributes", async () => {
				const attributes = { id: "spoofed", email: "a@b.c", role: undefined };

				expect(await adapter.insertUser({ id: "u1", attributes })).toEqual({
					id: "u1",
					attributes: { email: "a@b.c", name: null, role: "member" },
				});
				expect(await adapter.findUserById("spoofed")).toBeNull();
			});

			test("insertUser reports a duplicate id or unique attribute", async () => {
				await insertUser("u1");

				await expectAdapterError(adapter.insertUser({ id: "u1", attributes: { email: "other@b.c" } }), "insertUser", "UNIQUE_VIOLATION");
				await expectAdapterError(adapter.insertUser({ id: "u2", attributes: { email: "u1@example.com" } }), "insertUser", "UNIQUE_VIOLATION");
				expect(await adapter.findUserById("u2")).toBeNull();
			});

			test("findUserById returns null for an unknown user", async () => {
				await insertUser("u1");

				expect(await adapter.findUserById("missing")).toBeNull();
			});

			test("findUserByUnique returns the user with that id or unique attribute", async () => {
				const user = await insertUser("u1");
				await insertUser("u2");

				expect(await adapter.findUserByUnique("email", "u1@example.com")).toEqual(user);
				expect(await adapter.findUserByUnique("id", "u1")).toEqual(user);
				expect(await adapter.findUserByUnique("email", "missing@example.com")).toBeNull();
			});

			test("findUserByUnique rejects a field that is not a unique column", async () => {
				await insertUser("u1");

				for (const field of ["role", "unknown", "constructor"]) {
					await expectAdapterError(adapter.findUserByUnique(field, "member"), "findUserByUnique", "FIELD_NOT_UNIQUE");
				}
			});

			test("stores parameters verbatim", async () => {
				const id = `'; DROP TABLE users; -- "\\ é 🔑`;
				await adapter.insertUser({ id, attributes: { email: "a@b.c", name: id } });

				expect((await adapter.findUserById(id))?.attributes.name).toBe(id);
			});

			test("updateUserbyId writes only the given attributes of only that user", async () => {
				await adapter.insertUser({ id: "u1", attributes: { email: "a@b.c", name: "Ada" } });
				const other = await insertUser("u2");
				const attributes = { id: "spoofed", email: undefined, role: "admin" };

				await adapter.updateUserbyId("u1", { attributes });
				expect(await adapter.findUserById("u1")).toEqual({ id: "u1", attributes: { email: "a@b.c", name: "Ada", role: "admin" } });

				await adapter.updateUserbyId("u1", { attributes: { name: null } });
				expect((await adapter.findUserById("u1"))?.attributes.name).toBeNull();

				expect(await adapter.findUserById("u2")).toEqual(other);
			});

			test("updateUserbyId does nothing without changes or a matching user", async () => {
				const user = await insertUser("u1");

				await adapter.updateUserbyId("u1", {});
				await adapter.updateUserbyId("u1", { attributes: { email: undefined } });
				await adapter.updateUserbyId("missing", { attributes: { role: "admin" } });

				expect(await adapter.findUserById("u1")).toEqual(user);
			});

			test("updateUserbyId reports a unique attribute taken by another user", async () => {
				await insertUser("u1");
				await insertUser("u2");

				const update = adapter.updateUserbyId("u2", { attributes: { email: "u1@example.com" } });
				await expectAdapterError(update, "updateUserbyId", "UNIQUE_VIOLATION");
			});

			test("deleteUserById deletes only that user and cascades to its sessions", async () => {
				await insertUser("u1");
				await insertUser("u2");
				await adapter.insertSession(sessionRow("s1", "u1"));
				await adapter.insertSession(sessionRow("s2", "u2"));

				await adapter.deleteUserById("u1");
				await adapter.deleteUserById("missing");

				expect(await adapter.findUserById("u1")).toBeNull();
				expect(await adapter.findUserById("u2")).not.toBeNull();
				// Not checked through the join, which would hide a session left behind
				expect(await adapter.deleteSessionById("s1")).toBe(false);
				expect(await adapter.deleteSessionById("s2")).toBe(true);
			});

			test("deleteUserById reports a user that is still referenced", async () => {
				await insertUser("u1");
				await database.restrictAdapter.insertSession(sessionRow("s1", "u1"));

				await expectAdapterError(database.restrictAdapter.deleteUserById("u1"), "deleteUserById", "FOREIGN_KEY_VIOLATION");
				expect(await adapter.findUserById("u1")).not.toBeNull();
			});
		});

		describe("sessions", () => {
			beforeEach(async () => {
				await insertUser("u1");
				await insertUser("u2");
			});

			async function findSession(id: string) {
				return (await adapter.findSessionWithUserById(id))?.session;
			}

			test("insertSession returns the stored row with exact dates and secret hash", async () => {
				const row = sessionRow("s1", "u1", after(1));
				const inserted = await adapter.insertSession(row);

				for (const session of [inserted, await findSession("s1")]) {
					expect(session?.secretHash).toBeInstanceOf(Uint8Array);
					// Drivers may return a Buffer, which never equals a plain Uint8Array
					expect({ ...session, secretHash: Uint8Array.from(session?.secretHash ?? []) }).toEqual(row);
				}
			});

			test("insertSession ignores reserved keys and undefined values in the attributes", async () => {
				const attributes = { id: "spoofed", userId: "u2", createdAt: after(HOUR_MS), secretHash: new Uint8Array(32), ipAddress: undefined };

				const session = await adapter.insertSession({ ...sessionRow("s1", "u1"), attributes });

				expect(session).toMatchObject({ id: "s1", userId: "u1", createdAt: START, attributes: { ipAddress: null } });
				expect(Uint8Array.from(session.secretHash)).toEqual(SECRET_HASH);
			});

			test("insertSession reports a duplicate id and keeps the original", async () => {
				await adapter.insertSession(sessionRow("s1", "u1"));

				await expectAdapterError(adapter.insertSession(sessionRow("s1", "u2")), "insertSession", "UNIQUE_VIOLATION");
				expect((await findSession("s1"))?.userId).toBe("u1");
			});

			test("insertSession reports an unknown user", async () => {
				await expectAdapterError(adapter.insertSession(sessionRow("s1", "missing")), "insertSession", "FOREIGN_KEY_VIOLATION");
			});

			test("concurrent inserts each return their own row", async () => {
				const ids = Array.from({ length: 20 }, (_, i) => `s${i}`);

				const sessions = await Promise.all(ids.map((id) => adapter.insertSession(sessionRow(id, "u1"))));

				expect(sessions.map((session) => session.id)).toEqual(ids);
			});

			test("findSessionWithUserById joins the session with its own user", async () => {
				await adapter.insertSession(sessionRow("s1", "u1"));
				await adapter.insertSession(sessionRow("s2", "u2"));

				const found = await adapter.findSessionWithUserById("s2");

				expect(found?.session).toMatchObject({ id: "s2", userId: "u2", attributes: { ipAddress: "1.2.3.4" } });
				expect(found?.user).toEqual({ id: "u2", attributes: { email: "u2@example.com", name: null, role: "member" } });
				expect(await adapter.findSessionWithUserById("missing")).toBeNull();
			});

			test("findSessionWithUserById returns null when the user is missing", async () => {
				await database.orphanAdapter.insertSession(sessionRow("orphan", "missing"));

				expect(await database.orphanAdapter.findSessionWithUserById("orphan")).toBeNull();
				expect(await database.orphanAdapter.deleteSessionById("orphan")).toBe(true);
			});

			test("findSessionWithUserById returns null for a secret hash stored as text", async () => {
				const secretHash: unknown = "c2VjcmV0";
				await database.textHashAdapter.insertSession({ ...sessionRow("s1", "u1"), secretHash: secretHash as Uint8Array });

				expect(await database.textHashAdapter.findSessionWithUserById("s1")).toBeNull();
				expect(await database.textHashAdapter.deleteSessionById("s1")).toBe(true);
			});

			test("updateSessionbyId writes only the given fields of only that session", async () => {
				await adapter.insertSession(sessionRow("s1", "u1"));
				await adapter.insertSession(sessionRow("s2", "u1"));

				await adapter.updateSessionbyId("s1", { lastVerifiedAt: after(HOUR_MS) });
				expect(await findSession("s1")).toMatchObject({ createdAt: START, lastVerifiedAt: after(HOUR_MS), attributes: { ipAddress: "1.2.3.4" } });

				await adapter.updateSessionbyId("s1", { attributes: { ipAddress: null } });
				expect(await findSession("s1")).toMatchObject({ lastVerifiedAt: after(HOUR_MS), attributes: { ipAddress: null } });

				expect(await findSession("s2")).toMatchObject({ lastVerifiedAt: START, attributes: { ipAddress: "1.2.3.4" } });
			});

			test("updateSessionbyId ignores reserved keys, empty updates and unknown sessions", async () => {
				await adapter.insertSession(sessionRow("s1", "u1"));
				const before = await findSession("s1");
				const attributes = { id: "spoofed", userId: "u2", lastVerifiedAt: after(HOUR_MS), ipAddress: undefined };

				await adapter.updateSessionbyId("s1", { attributes });
				await adapter.updateSessionbyId("s1", {});
				await adapter.updateSessionbyId("missing", { lastVerifiedAt: after(HOUR_MS) });

				expect(before).toBeDefined();
				expect(await findSession("s1")).toEqual(before);
			});

			test("deleteSessionById deletes only that session and reports whether it existed", async () => {
				await adapter.insertSession(sessionRow("s1", "u1"));
				await adapter.insertSession(sessionRow("s2", "u1"));

				expect(await adapter.deleteSessionById("s1")).toBe(true);
				expect(await adapter.deleteSessionById("s1")).toBe(false);
				expect(await findSession("s2")).toBeDefined();
			});

			test("deleteSessionsByUserId deletes all sessions of only that user", async () => {
				await adapter.insertSession(sessionRow("s1", "u1"));
				await adapter.insertSession(sessionRow("s2", "u1"));
				await adapter.insertSession(sessionRow("s3", "u2"));

				expect(await adapter.deleteSessionsByUserId("u1")).toBe(true);
				expect(await adapter.deleteSessionsByUserId("u1")).toBe(false);
				expect(await findSession("s1")).toBeUndefined();
				expect(await findSession("s2")).toBeUndefined();
				expect(await findSession("s3")).toBeDefined();
			});

			test("deleteExpiredSessions counts the sessions at or before the cutoff, to the millisecond", async () => {
				await adapter.insertSession(sessionRow("expired", "u1", after(-1)));
				await adapter.insertSession(sessionRow("boundary", "u2", START));
				await adapter.insertSession(sessionRow("active", "u1", after(1)));

				expect(await adapter.deleteExpiredSessions({ lastVerifiedAt: START })).toBe(2);
				expect(await adapter.deleteExpiredSessions({ lastVerifiedAt: START })).toBe(0);
				expect(await findSession("active")).toBeDefined();
			});

			test("deleteExpiredSessions compares createdAt when only its cutoff is set", async () => {
				const lastVerifiedAt = after(HOUR_MS);
				await adapter.insertSession({ ...sessionRow("expired", "u1", lastVerifiedAt), createdAt: START });
				await adapter.insertSession({ ...sessionRow("active", "u1", lastVerifiedAt), createdAt: after(1) });

				expect(await adapter.deleteExpiredSessions({ createdAt: START })).toBe(1);
				expect(await findSession("expired")).toBeUndefined();
				expect(await findSession("active")).toBeDefined();
			});

			test("deleteExpiredSessions deletes the sessions matching either cutoff", async () => {
				await adapter.insertSession({ ...sessionRow("inactive", "u1", after(10)), createdAt: after(5) });
				await adapter.insertSession({ ...sessionRow("old", "u1", after(20)), createdAt: START });
				await adapter.insertSession({ ...sessionRow("active", "u1", after(20)), createdAt: after(5) });

				expect(await adapter.deleteExpiredSessions({ lastVerifiedAt: after(10), createdAt: START })).toBe(2);
				expect(await findSession("active")).toBeDefined();
			});

			test("deleteExpiredSessions deletes nothing without a cutoff", async () => {
				await adapter.insertSession(sessionRow("s1", "u1"));

				expect(await adapter.deleteExpiredSessions({})).toBe(0);
				expect(await findSession("s1")).toBeDefined();
			});
		});

		const operations: { [Operation in keyof TestAdapter]: (adapter: TestAdapter) => Promise<unknown> } = {
			insertSession: (a) => a.insertSession(sessionRow("s1", "u1")),
			updateSessionbyId: (a) => a.updateSessionbyId("s1", { lastVerifiedAt: START }),
			deleteSessionById: (a) => a.deleteSessionById("s1"),
			deleteSessionsByUserId: (a) => a.deleteSessionsByUserId("u1"),
			deleteExpiredSessions: (a) => a.deleteExpiredSessions({ lastVerifiedAt: START }),
			findSessionWithUserById: (a) => a.findSessionWithUserById("s1"),
			insertUser: (a) => a.insertUser({ id: "u1", attributes: { email: "a@b.c" } }),
			findUserById: (a) => a.findUserById("u1"),
			findUserByUnique: (a) => a.findUserByUnique("email", "a@b.c"),
			updateUserbyId: (a) => a.updateUserbyId("u1", { attributes: { role: "admin" } }),
			deleteUserById: (a) => a.deleteUserById("u1"),
		};

		test.each(Object.entries(operations))("%s wraps a failed query in an AdapterError", async (operation, run) => {
			await expectAdapterError(run(database.missingAdapter), operation, "DATABASE_ERROR");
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
				expect((await adapter.findSessionWithUserById(value.id))?.session.lastVerifiedAt).toEqual(after(1.5 * HOUR_MS));

				// Past the timeout since creation, but not since the refresh
				setSystemTime(after(3 * HOUR_MS));
				expect(await nyx.session.validateToken(token)).not.toBeNull();

				setSystemTime(after(6 * HOUR_MS));
				expect(await nyx.session.validateToken(token)).toBeNull();
				expect(await adapter.deleteSessionById(value.id)).toBe(false);
			});

			test("translates constraint violations into NyxError codes", async () => {
				const nyx = createNyx();
				const user = await nyx.user.create({ email: "a@b.c" });
				await database.restrictAdapter.insertSession(sessionRow("s1", user.id));

				expect(NyxError.is("USER_ALREADY_EXISTS", await rejection(nyx.user.create({ email: "a@b.c" })))).toBe(true);
				expect(NyxError.is("USER_NOT_FOUND", await rejection(nyx.session.create("missing", {})))).toBe(true);
				expect(NyxError.is("USER_IN_USE", await rejection(nyx.user.delete(user.id)))).toBe(true);
			});
		});
	});
}
