import { afterAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { AdapterError, Nyx, NyxError, TimeSpan } from "../../src";
import { expectResult, MockAdapter } from "../utils/mock-adapter";

const BASE_TIME = new Date("2026-01-01T00:00:00.000Z");
const INACTIVITY = new TimeSpan(10, "m");
const CHECK = new TimeSpan(1, "m");

let nowMs = BASE_TIME.getTime();
const advance = (ms: number) => {
	nowMs += ms;
	setSystemTime(new Date(nowMs));
};

beforeEach(() => {
	nowMs = BASE_TIME.getTime();
	setSystemTime(new Date(nowMs));
});
afterAll(() => setSystemTime());

function createNyx(adapter: MockAdapter) {
	return new Nyx({
		adapter,
		session: {
			inactivityTimeout: INACTIVITY,
			activityCheckInterval: CHECK,
			mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }),
		},
		user: { mapUserAttributes: (attributes) => ({ email: attributes.email }) },
	});
}

async function seedUser(adapter: MockAdapter, id = "user-1") {
	await adapter.insertUser({ id, attributes: { email: `${id}@b.c` } });
}

describe("sliding expiry", () => {
	test("a session that is used regularly never expires", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		const { token } = await nyx.session.create("user-1", {});

		for (let i = 0; i < 100; i++) {
			advance(5 * 60_000);
			expectResult(await nyx.session.validateToken(token));
		}
		advance(INACTIVITY.milliseconds());
		expect(await nyx.session.validateToken(token)).toBeNull();
	});
});

describe("fresh (3.2)", () => {
	test("fresh is false until the activity check interval elapses, then true", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		const { token } = await nyx.session.create("user-1", {});

		advance(30_000);
		expect(expectResult(await nyx.session.validateToken(token)).fresh).toBe(false);

		advance(31_000);
		const refreshed = expectResult(await nyx.session.validateToken(token));
		expect(refreshed.fresh).toBe(true);
		expect(refreshed.session.lastVerifiedAt.getTime()).toBe(nowMs);
	});

	test("fresh stays false when the refresh write fails", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		const { token } = await nyx.session.create("user-1", {});
		adapter.fail("updateSessionById");
		advance(2 * 60_000);
		expect(expectResult(await nyx.session.validateToken(token)).fresh).toBe(false);
	});
});

describe("consistent return types (3.3)", () => {
	test("user.updateAttributes and user.delete report whether the user existed", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		expect(await nyx.user.updateAttributes("missing", { email: "x@y.z" })).toBe(false);
		expect(await nyx.user.updateAttributes("user-1", { email: "x@y.z" })).toBe(true);
		expect(await nyx.user.delete("missing")).toBe(false);
		expect(await nyx.user.delete("user-1")).toBe(true);
	});
});

describe("optional mappers (3.4)", () => {
	test("expose no attributes when the mappers are omitted", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", passwordHash: "secret" } });
		const nyx = new Nyx({ adapter });

		const { token, value } = await nyx.session.create("user-1");
		expect(Object.keys(value).sort()).toEqual(["createdAt", "id", "lastVerifiedAt", "userId"]);

		const result = expectResult(await nyx.session.validateToken(token));
		expect(result.user).toEqual({ id: "user-1" });
		expect(await nyx.user.get("user-1")).toEqual({ id: "user-1" });
	});
});

describe("invalidateAll except (3.5)", () => {
	test("keeps the excepted session and deletes the others", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		await seedUser(adapter, "user-2");
		const nyx = createNyx(adapter);
		const keep = await nyx.session.create("user-1", {});
		await nyx.session.create("user-1", {});
		await nyx.session.create("user-1", {});
		const other = await nyx.session.create("user-2", {});

		expect(await nyx.session.invalidateAll("user-1", { except: keep.value.id })).toBe(true);
		expect(adapter.sessions.has(keep.value.id)).toBe(true);
		expect(adapter.sessions.has(other.value.id)).toBe(true);
		expect(adapter.sessions.size).toBe(2);
		expect(await nyx.session.invalidateAll("user-1", { except: keep.value.id })).toBe(false);
	});
});

describe("UNIQUE_VIOLATION details (3.6)", () => {
	test("carries fields and constraint to the NyxError, and maps ID_COLLISION", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);
		adapter.insertUser = async () => {
			throw new AdapterError("UNIQUE_VIOLATION", "taken", { fields: ["email"], constraint: "users_email_unique" });
		};
		const error = await nyx.user.create({ email: "a@b.c" }).catch((e: unknown) => e);
		expect(NyxError.is(error)).toBe(true);
		expect((error as NyxError).code).toBe("UNIQUE_VIOLATION");
		expect((error as NyxError).fields).toEqual(["email"]);
		expect((error as NyxError).constraint).toBe("users_email_unique");

		adapter.insertUser = async () => {
			throw new AdapterError("ID_COLLISION", "id taken");
		};
		const collision = await nyx.user.create({ email: "a@b.c" }).catch((e: unknown) => e);
		expect((collision as NyxError).code).toBe("ID_COLLISION");
	});
});

describe("branded errors (3.7)", () => {
	test("is() recognizes errors by brand, not by class identity", () => {
		const foreign = Object.create(null) as Record<symbol, unknown>;
		foreign[Symbol.for("nyx-auth.NyxError")] = true;
		expect(NyxError.is(foreign)).toBe(true);
		expect(AdapterError.is(foreign)).toBe(false);

		expect(NyxError.is(new NyxError("INVALID_OPTIONS", "x"))).toBe(true);
		expect(AdapterError.is(new AdapterError("INVALID_OPTIONS", "x"))).toBe(true);
		expect(NyxError.is(new AdapterError("INVALID_OPTIONS", "x"))).toBe(false);
		expect(NyxError.is(new Error("x"))).toBe(false);
		expect(NyxError.is(null)).toBe(false);
		expect(NyxError.is("NyxError")).toBe(false);
	});
});

describe("findSessionById (3.8)", () => {
	test("raw.get uses the adapter's findSessionById, so a session without a user is found", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		const { value } = await nyx.session.create("user-1", {});
		adapter.users.clear();

		expect((await nyx.session.raw.get(value.id))?.id).toBe(value.id);
		expect(adapter.calls).toContain("findSessionById");
	});

	test("raw.get falls back to the joined lookup when the adapter has no findSessionById", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		const { value } = await nyx.session.create("user-1", {});
		(adapter as { findSessionById?: unknown }).findSessionById = undefined;

		expect((await nyx.session.raw.get(value.id))?.id).toBe(value.id);
		expect(adapter.calls).toContain("findSessionWithUserById");
	});
});

describe("missing user on create (3.9)", () => {
	test("maps a foreign key violation to USER_NOT_FOUND", async () => {
		const adapter = new MockAdapter();
		adapter.enforceForeignKeys = true;
		const nyx = createNyx(adapter);

		const error = await nyx.session.create("nobody", {}).catch((e: unknown) => e);
		expect(NyxError.is(error)).toBe(true);
		expect((error as NyxError).code).toBe("USER_NOT_FOUND");
		expect(AdapterError.is((error as NyxError).cause)).toBe(true);
	});

	test("rethrows other adapter errors unchanged", async () => {
		const adapter = new MockAdapter();
		adapter.fail("insertSession");
		await expect(createNyx(adapter).session.create("user-1", {})).rejects.toThrow("mock failure");
	});
});

describe("batched invalidateExpiredSessions (3.10)", () => {
	test("deletes at most `limit` sessions per call and returns the count", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		for (let i = 0; i < 5; i++) await nyx.session.create("user-1", {});
		advance(INACTIVITY.milliseconds());

		expect(await nyx.session.invalidateExpiredSessions({ limit: 2 })).toBe(2);
		expect(await nyx.session.invalidateExpiredSessions({ limit: 2 })).toBe(2);
		expect(await nyx.session.invalidateExpiredSessions({ limit: 2 })).toBe(1);
		expect(await nyx.session.invalidateExpiredSessions({ limit: 2 })).toBe(0);
	});

	test("rejects an invalid limit", async () => {
		const nyx = createNyx(new MockAdapter());
		for (const limit of [0, -1, 1.5, Number.NaN]) {
			const error = await nyx.session.invalidateExpiredSessions({ limit }).catch((e: unknown) => e);
			expect((error as NyxError).code).toBe("INVALID_OPTIONS");
		}
	});
});

describe("validateToken input (3.11)", () => {
	test("returns null for null and undefined without touching the adapter", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);
		expect(await nyx.session.validateToken(null)).toBeNull();
		expect(await nyx.session.validateToken(undefined)).toBeNull();
		expect(adapter.calls).toEqual([]);
	});
});

describe("session.rotate (3.12)", () => {
	test("issues a new secret for the same session and invalidates the old token", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		const created = await nyx.session.create("user-1", { ipAddress: "1.2.3.4" });

		const rotated = expectResult(await nyx.session.rotate("user-1", created.value.id));
		expect(rotated.token).not.toBe(created.token);
		expect(rotated.token.startsWith(`${created.value.id}.`)).toBe(true);
		expect(rotated.value.id).toBe(created.value.id);
		expect(rotated.value.ipAddress).toBe("1.2.3.4");

		expect(await nyx.session.validateToken(created.token)).toBeNull();
		expect(expectResult(await nyx.session.validateToken(rotated.token)).session.id).toBe(created.value.id);
	});

	test("returns null for another user's, a missing, or an expired session", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		await seedUser(adapter, "user-2");
		const nyx = createNyx(adapter);
		const { token, value } = await nyx.session.create("user-1", {});

		expect(await nyx.session.rotate("user-2", value.id)).toBeNull();
		expect(await nyx.session.rotate("user-1", "missing")).toBeNull();
		expect(expectResult(await nyx.session.validateToken(token)).session.id).toBe(value.id);

		advance(INACTIVITY.milliseconds());
		expect(await nyx.session.rotate("user-1", value.id)).toBeNull();
	});
});
