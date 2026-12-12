import { describe, expect, test } from "bun:test";
import { type Adapter, AdapterError, type Attributes, Nyx, NyxError } from "@nyx-auth/core";

/**
 * The adapter shape every dialect's conformance tables produce:
 *
 * - users: `id` (primary key), `email` (unique), `nickname` (nullable, not unique)
 * - sessions: the base columns plus a nullable `ipAddress`
 */
export type ConformanceAdapter = Adapter<
	Attributes<{ ipAddress: string | null }, { ipAddress?: string | null }>,
	Attributes<{ email: string; nickname: string | null }, { email: string; nickname?: string | null }, "email">
>;

export interface ConformanceContext {
	adapter: ConformanceAdapter;
	/** Counts the rows of the sessions table, bypassing the adapter. */
	countSessions(): Promise<number>;
	/** Whether the database names the violated columns (MySQL only reports the key name). */
	reportsViolatedFields?: boolean;
}

function expectResult<T>(result: T): NonNullable<T> {
	expect(result).not.toBeNull();
	return result as NonNullable<T>;
}

const DATE = new Date("2026-01-01T00:00:00.000Z");

async function insertSession(adapter: ConformanceAdapter, id: string, userId: string, lastVerifiedAt: Date = DATE) {
	return adapter.insertSession({
		id,
		userId,
		secretHash: new Uint8Array(32).fill(1),
		createdAt: lastVerifiedAt,
		lastVerifiedAt,
		attributes: { ipAddress: "1.2.3.4" },
	});
}

/**
 * Runs the behavior every {@link Adapter} implementation must share against
 * one dialect. `setup` must return an adapter over freshly created, empty tables.
 */
export function runAdapterConformance(dialect: string, setup: () => Promise<ConformanceContext>): void {
	describe(`DrizzleAdapter ${dialect} conformance`, () => {
		test("inserts a session and finds it joined with its user", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

			const inserted = await insertSession(adapter, "session-1", "user-1");
			expect(inserted.attributes.ipAddress).toBe("1.2.3.4");

			const { session, user } = expectResult(await adapter.findSessionWithUserById("session-1"));
			expect(session.id).toBe("session-1");
			expect(session.userId).toBe("user-1");
			expect(session.secretHash).toBeInstanceOf(Uint8Array);
			expect(session.createdAt.getTime()).toBe(DATE.getTime());
			expect(session.attributes.ipAddress).toBe("1.2.3.4");
			expect(user.attributes.email).toBe("a@b.c");
		});

		test("attributes cannot overwrite base columns on insert", async () => {
			const { adapter } = await setup();
			const user = await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", id: "spoofed" } as never });
			expect(user.id).toBe("user-1");

			const session = await adapter.insertSession({
				id: "session-1",
				userId: "user-1",
				secretHash: new Uint8Array(32).fill(1),
				createdAt: DATE,
				lastVerifiedAt: DATE,
				attributes: { ipAddress: null, id: "spoofed", userId: "spoofed" } as never,
			});
			expect(session.id).toBe("session-1");
			expect(session.userId).toBe("user-1");
		});

		test("performs user CRUD", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

			expect(expectResult(await adapter.findUserById("user-1")).attributes.email).toBe("a@b.c");

			await adapter.updateUserById("user-1", { attributes: { email: "b@c.d", nickname: undefined } });
			expect(expectResult(await adapter.findUserById("user-1")).attributes).toEqual({ email: "b@c.d", nickname: null });

			// Nothing to write is a no-op, not an error.
			await adapter.updateUserById("user-1", { attributes: { nickname: undefined } });

			await adapter.deleteUserById("user-1");
			expect(await adapter.findUserById("user-1")).toBeNull();
		});

		test("deleting a user cascades to its sessions", async () => {
			const { adapter, countSessions } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
			await insertSession(adapter, "s1", "user-1");
			await insertSession(adapter, "s2", "user-1");

			await adapter.deleteUserById("user-1");
			expect(await countSessions()).toBe(0);
			expect(await adapter.findSessionWithUserById("s1")).toBeNull();
		});

		describe("updateSessionById", () => {
			test("updates a session of the user", async () => {
				const { adapter } = await setup();
				await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
				await insertSession(adapter, "s1", "user-1");
				const later = new Date("2026-01-02T00:00:00.000Z");

				expect(await adapter.updateSessionById("user-1", "s1", { lastVerifiedAt: later, attributes: { ipAddress: "5.5.5.5" } })).toBe(true);

				const { session } = expectResult(await adapter.findSessionWithUserById("s1"));
				expect(session.lastVerifiedAt.getTime()).toBe(later.getTime());
				expect(session.attributes.ipAddress).toBe("5.5.5.5");
			});

			test("does not update a session of another user", async () => {
				const { adapter } = await setup();
				await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
				await adapter.insertUser({ id: "user-2", attributes: { email: "d@e.f" } });
				await insertSession(adapter, "s1", "user-1");

				expect(await adapter.updateSessionById("user-2", "s1", { attributes: { ipAddress: "6.6.6.6" } })).toBe(false);
				expect(expectResult(await adapter.findSessionWithUserById("s1")).session.attributes.ipAddress).toBe("1.2.3.4");
			});

			test("returns false when there is nothing to write", async () => {
				const { adapter } = await setup();
				await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
				await insertSession(adapter, "s1", "user-1");

				expect(await adapter.updateSessionById("user-1", "s1", { attributes: { ipAddress: undefined } })).toBe(false);
			});

			test("never writes the immutable id or userId", async () => {
				const { adapter } = await setup();
				await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
				await insertSession(adapter, "s1", "user-1");

				await adapter.updateSessionById("user-1", "s1", { attributes: { ipAddress: "5.5.5.5", id: "x", userId: "y" } as never });
				const { session } = expectResult(await adapter.findSessionWithUserById("s1"));
				expect(session.id).toBe("s1");
				expect(session.userId).toBe("user-1");
			});
		});

		test("deletes sessions by id and by user", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
			await insertSession(adapter, "s1", "user-1");
			await insertSession(adapter, "s2", "user-1");

			expect(await adapter.deleteSessionById("user-1", "s1")).toBe(true);
			expect(await adapter.deleteSessionById("user-1", "s1")).toBe(false);
			expect(await adapter.deleteSessionsByUserId("user-1")).toBe(true);
			expect(await adapter.deleteSessionsByUserId("user-1")).toBe(false);
		});

		test("deleteSessionById does not delete a session of another user", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
			await adapter.insertUser({ id: "user-2", attributes: { email: "d@e.f" } });
			await insertSession(adapter, "s1", "user-1");

			expect(await adapter.deleteSessionById("user-2", "s1")).toBe(false);
			expect(await adapter.findSessionWithUserById("s1")).not.toBeNull();
		});

		test("deleteExpiredSessions removes only sessions at or before the cutoff", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
			const cutoff = new Date("2026-01-01T00:10:00.000Z");
			await insertSession(adapter, "expired", "user-1", new Date("2026-01-01T00:00:00.000Z"));
			await insertSession(adapter, "boundary", "user-1", cutoff);
			await insertSession(adapter, "active", "user-1", new Date("2026-01-01T00:20:00.000Z"));

			expect(await adapter.deleteExpiredSessions({ inactiveBefore: cutoff })).toBe(2);
			expect(await adapter.findSessionWithUserById("expired")).toBeNull();
			expect(await adapter.findSessionWithUserById("boundary")).toBeNull();
			expect(await adapter.findSessionWithUserById("active")).not.toBeNull();
		});

		test("deleteExpiredSessions deletes at most `limit` sessions", async () => {
			const { adapter, countSessions } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
			for (const id of ["s1", "s2", "s3", "s4", "s5"]) await insertSession(adapter, id, "user-1");
			const inactiveBefore = new Date("2026-01-02T00:00:00.000Z");

			expect(await adapter.deleteExpiredSessions({ inactiveBefore, limit: 2 })).toBe(2);
			expect(await countSessions()).toBe(3);
			expect(await adapter.deleteExpiredSessions({ inactiveBefore, limit: 2 })).toBe(2);
			expect(await adapter.deleteExpiredSessions({ inactiveBefore, limit: 2 })).toBe(1);
			expect(await adapter.deleteExpiredSessions({ inactiveBefore, limit: 2 })).toBe(0);
			expect(await countSessions()).toBe(0);
		});

		test("deleteSessionsByUserId keeps the excepted session and other users' sessions", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
			await adapter.insertUser({ id: "user-2", attributes: { email: "d@e.f" } });
			await insertSession(adapter, "keep", "user-1");
			await insertSession(adapter, "drop-1", "user-1");
			await insertSession(adapter, "drop-2", "user-1");
			await insertSession(adapter, "other", "user-2");

			expect(await adapter.deleteSessionsByUserId("user-1", { exceptSessionId: "keep" })).toBe(true);
			expect((await adapter.findSessionsByUserId("user-1")).map((s) => s.id)).toEqual(["keep"]);
			expect(await adapter.findSessionWithUserById("other")).not.toBeNull();
			expect(await adapter.deleteSessionsByUserId("user-1", { exceptSessionId: "keep" })).toBe(false);
		});

		test("findSessionById returns the session without needing its user", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
			await insertSession(adapter, "s1", "user-1");

			const session = expectResult(await adapter.findSessionById?.("s1"));
			expect(session.id).toBe("s1");
			expect(session.userId).toBe("user-1");
			expect(session.secretHash).toBeInstanceOf(Uint8Array);
			expect(session.attributes.ipAddress).toBe("1.2.3.4");
			expect(await adapter.findSessionById?.("missing")).toBeNull();
		});

		test("insertSession throws FOREIGN_KEY_VIOLATION for a user that does not exist", async () => {
			const { adapter, countSessions } = await setup();

			const error = await insertSession(adapter, "s1", "nobody").catch((e: unknown) => e);
			expect(error).toBeInstanceOf(AdapterError);
			expect((error as AdapterError).code).toBe("FOREIGN_KEY_VIOLATION");
			expect(await countSessions()).toBe(0);
		});

		test("updateUserById and deleteUserById report whether a user matched", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

			expect(await adapter.updateUserById("user-1", { attributes: { nickname: "al" } })).toBe(true);
			// Writing the value that is already stored still counts as a match.
			expect(await adapter.updateUserById("user-1", { attributes: { nickname: "al" } })).toBe(true);
			expect(await adapter.updateUserById("user-1", { attributes: { nickname: undefined } })).toBe(false);
			expect(await adapter.updateUserById("missing", { attributes: { nickname: "x" } })).toBe(false);

			expect(await adapter.deleteUserById("missing")).toBe(false);
			expect(await adapter.deleteUserById("user-1")).toBe(true);
			expect(await adapter.deleteUserById("user-1")).toBe(false);
		});

		test("findSessionsByUserId returns only that user's sessions", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
			await adapter.insertUser({ id: "user-2", attributes: { email: "d@e.f" } });
			await insertSession(adapter, "session-1", "user-1");
			await insertSession(adapter, "session-2", "user-1");
			await insertSession(adapter, "session-3", "user-2");

			const sessions = await adapter.findSessionsByUserId("user-1");
			expect(sessions.map((s) => s.id).sort()).toEqual(["session-1", "session-2"]);
			expect(await adapter.findSessionsByUserId("user-3")).toEqual([]);
		});

		describe("findUserByUniqueAttribute", () => {
			test("returns the user matching a unique attribute", async () => {
				const { adapter } = await setup();
				await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

				expect(expectResult(await adapter.findUserByUniqueAttribute("email", "a@b.c"))).toEqual({
					id: "user-1",
					attributes: { email: "a@b.c", nickname: null },
				});
				expect(await adapter.findUserByUniqueAttribute("email", "missing@b.c")).toBeNull();
			});

			test("throws INVALID_UNIQUE_KEY for a non-unique column, the primary key, and unknown keys", async () => {
				const { adapter } = await setup();

				for (const key of ["nickname", "id", "nope"]) {
					const error = await adapter.findUserByUniqueAttribute(key as "email", "x").catch((e: unknown) => e);
					expect(error).toBeInstanceOf(AdapterError);
					expect((error as AdapterError).code).toBe("INVALID_UNIQUE_KEY");
				}
			});
		});

		test("throws UNIQUE_VIOLATION when inserting or updating a user into a taken unique value", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
			await adapter.insertUser({ id: "user-2", attributes: { email: "d@e.f" } });

			const inserted = await adapter.insertUser({ id: "user-3", attributes: { email: "a@b.c" } }).catch((e: unknown) => e);
			expect(inserted).toBeInstanceOf(AdapterError);
			expect((inserted as AdapterError).code).toBe("UNIQUE_VIOLATION");

			const updated = await adapter.updateUserById("user-2", { attributes: { email: "a@b.c" } }).catch((e: unknown) => e);
			expect(updated).toBeInstanceOf(AdapterError);
			expect((updated as AdapterError).code).toBe("UNIQUE_VIOLATION");
		});

		test("UNIQUE_VIOLATION reports which attribute collided", async () => {
			const { adapter, reportsViolatedFields = true } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

			const error = (await adapter.insertUser({ id: "user-2", attributes: { email: "a@b.c" } }).catch((e: unknown) => e)) as AdapterError;
			expect(error.code).toBe("UNIQUE_VIOLATION");
			if (reportsViolatedFields) {
				expect(error.fields).toEqual(["email"]);
			} else {
				expect(error.constraint).toMatch(/email/);
			}
		});

		test("inserting a user with an id that is in use throws ID_COLLISION, not UNIQUE_VIOLATION", async () => {
			const { adapter } = await setup();
			await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });

			const error = (await adapter.insertUser({ id: "user-1", attributes: { email: "other@b.c" } }).catch((e: unknown) => e)) as AdapterError;
			expect(error).toBeInstanceOf(AdapterError);
			expect(error.code).toBe("ID_COLLISION");
		});

		test("round trips a session through Nyx", async () => {
			const { adapter } = await setup();
			const nyx = new Nyx({
				adapter,
				session: { mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }) },
				user: { mapUserAttributes: (attributes) => ({ email: attributes.email }) },
			});

			const createdUser = await nyx.user.create({ email: "a@b.c" });
			const { token, value } = await nyx.session.create(createdUser.id, { ipAddress: "1.2.3.4" });

			const { session, user } = expectResult(await nyx.session.validateToken(token));
			expect(session.id).toBe(value.id);
			expect(session.ipAddress).toBe("1.2.3.4");
			expect(user.email).toBe("a@b.c");
			expect("secretHash" in session).toBe(false);

			expect(expectResult(await nyx.user.getBy("email", "a@b.c")).id).toBe(createdUser.id);
			expect(await nyx.session.updateAttributes(createdUser.id, value.id, { ipAddress: "9.9.9.9" })).toBe(true);
			expect(await nyx.session.invalidate(createdUser.id, value.id)).toBe(true);
			expect(await nyx.session.validateToken(token)).toBeNull();
		});

		test("Nyx maps a missing user to USER_NOT_FOUND and an id clash to ID_COLLISION", async () => {
			const { adapter } = await setup();
			const nyx = new Nyx({ adapter, user: { createId: () => "fixed-id" } });

			const missing = await nyx.session.create("nobody").catch((e: unknown) => e);
			expect(NyxError.is(missing)).toBe(true);
			expect((missing as NyxError).code).toBe("USER_NOT_FOUND");

			await nyx.user.create({ email: "a@b.c" });
			const clash = await nyx.user.create({ email: "b@c.d" }).catch((e: unknown) => e);
			expect((clash as NyxError).code).toBe("ID_COLLISION");
			const taken = await new Nyx({ adapter }).user.create({ email: "a@b.c" }).catch((e: unknown) => e);
			expect((taken as NyxError).code).toBe("UNIQUE_VIOLATION");
			expect((taken as NyxError).cause).toBeInstanceOf(AdapterError);
		});
	});
}
