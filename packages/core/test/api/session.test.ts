import { afterAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { type DatabaseSession, Nyx, TimeSpan } from "../../src";
import * as crypto from "../../src/utils/crypto";
import { hashSecret } from "../../src/utils/crypto";
import { expectResult, MockAdapter, type TestNyx } from "../utils/mock-adapter";

const BASE_TIME = new Date("2026-01-01T00:00:00.000Z");
const INACTIVITY_TIMEOUT = new TimeSpan(10, "m");
const ACTIVITY_CHECK_INTERVAL = new TimeSpan(1, "m");
const SESSION_TOKEN_PATTERN = /^[a-kmnp-z2-9]{32}\.[a-kmnp-z2-9]{32}$/;

// Session expiry reads the system clock, so the tests move it with setSystemTime.
let nowMs = BASE_TIME.getTime();
const advance = (ms: number) => {
	nowMs += ms;
	setSystemTime(new Date(nowMs));
};

beforeEach(() => {
	nowMs = BASE_TIME.getTime();
	setSystemTime(new Date(nowMs));
});

afterAll(() => {
	setSystemTime();
});

function createNyx(adapter: MockAdapter): TestNyx {
	return new Nyx({
		adapter,
		session: {
			inactivityTimeout: INACTIVITY_TIMEOUT,
			activityCheckInterval: ACTIVITY_CHECK_INTERVAL,
			mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }),
		},
		user: {
			mapUserAttributes: (attributes) => ({ email: attributes.email }),
		},
	});
}

async function seedUser(adapter: MockAdapter, id = "user-1") {
	await adapter.insertUser({ id, attributes: { email: "a@b.c" } });
}

function makeSession(id: string, userId: string, lastVerifiedAtMs: number): DatabaseSession<Record<string, unknown>> {
	return {
		id,
		userId,
		secretHash: new Uint8Array(32),
		createdAt: new Date(lastVerifiedAtMs),
		lastVerifiedAt: new Date(lastVerifiedAtMs),
		attributes: { ipAddress: "1.2.3.4" },
	};
}

describe("nyx.session.raw", () => {
	test("get returns the stored session including the secret hash", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		const { value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.1.1.1" }));

		const stored = expectResult(await nyx.session.raw.get(value.id));
		expect(stored.id).toBe(value.id);
		expect(stored.attributes).toEqual({ ipAddress: "1.1.1.1" });
		expect(stored.secretHash).toBeInstanceOf(Uint8Array);
	});

	test("get returns null for an unknown id", async () => {
		const nyx = createNyx(new MockAdapter());
		expect(await nyx.session.raw.get("missing")).toBeNull();
	});

	test("listByUserId returns every stored session of the user, expired ones included", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		expectResult(await nyx.session.create("user-1", { ipAddress: "1.1.1.1" }));
		advance(INACTIVITY_TIMEOUT.milliseconds());
		expectResult(await nyx.session.create("user-1", { ipAddress: "2.2.2.2" }));

		const sessions = expectResult(await nyx.session.raw.listByUserId("user-1"));
		expect(sessions).toHaveLength(2);
	});
});

describe("nyx.session.listByUserId", () => {
	test("returns the user's active sessions without the secret hash", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		await seedUser(adapter, "user-2");
		const nyx = createNyx(adapter);
		const first = expectResult(await nyx.session.create("user-1", { ipAddress: "1.1.1.1" }));
		expectResult(await nyx.session.create("user-2", { ipAddress: "2.2.2.2" }));

		const sessions = expectResult(await nyx.session.listByUserId("user-1"));

		expect(sessions).toHaveLength(1);
		expect(sessions[0]).toEqual({
			id: first.value.id,
			userId: "user-1",
			ipAddress: "1.1.1.1",
			createdAt: BASE_TIME,
			lastVerifiedAt: BASE_TIME,
		});
		expect(sessions[0]).not.toHaveProperty("secretHash");
	});

	test("returns an empty array when the user has no sessions", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		expect(expectResult(await nyx.session.listByUserId("user-1"))).toEqual([]);
	});

	test("leaves out sessions that exceeded the inactivity timeout", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);
		expectResult(await nyx.session.create("user-1", { ipAddress: "1.1.1.1" }));
		advance(INACTIVITY_TIMEOUT.milliseconds());
		expectResult(await nyx.session.create("user-1", { ipAddress: "2.2.2.2" }));

		const sessions = expectResult(await nyx.session.listByUserId("user-1"));

		expect(sessions.map((s) => s.ipAddress)).toEqual(["2.2.2.2"]);
	});

	test("throws the adapter error on adapter failure", async () => {
		const adapter = new MockAdapter();
		adapter.fail("findSessionsByUserId");
		const nyx = createNyx(adapter);

		await expect(nyx.session.listByUserId("user-1")).rejects.toThrow("mock failure");
	});
});

describe("nyx.session.create", () => {
	test("returns a well-formed token and stores the secret hash", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token, value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		expect(token).toMatch(SESSION_TOKEN_PATTERN);

		const [id, secret] = token.split(".") as [string, string];
		const stored = adapter.sessions.get(id);
		expect(stored).toBeDefined();
		expect(stored?.userId).toBe("user-1");
		expect(stored?.secretHash).toEqual(await hashSecret(secret));

		expect(value).toEqual({
			ipAddress: "1.2.3.4",
			id,
			userId: "user-1",
			createdAt: BASE_TIME,
			lastVerifiedAt: BASE_TIME,
		});
		expect("secretHash" in value).toBe(false);
	});

	test("throws the adapter error when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("insertSession");
		const nyx = createNyx(adapter);

		await expect(nyx.session.create("user-1", {})).rejects.toThrow("mock failure");
	});
});

describe("nyx.session.validateToken", () => {
	test("returns the session and its user for a valid token", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token, value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		const { session, user } = expectResult(await nyx.session.validateToken(token));
		expect(session.id).toBe(value.id);
		expect(session.userId).toBe("user-1");
		expect(session.ipAddress).toBe("1.2.3.4");
		expect("secretHash" in session).toBe(false);
		expect(user).toEqual({ email: "a@b.c", id: "user-1" });
	});

	test("returns null for a malformed token without hitting the adapter", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		expect(await nyx.session.validateToken("not-a-token")).toBeNull();
		expect(await nyx.session.validateToken("tooshort.x")).toBeNull();
		expect(await nyx.session.validateToken("")).toBeNull();
		expect(adapter.calls).not.toContain("findSessionWithUserById");
	});

	test("returns null for an unknown session id", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const unknownToken = `${"a".repeat(32)}.${"a".repeat(32)}`;
		expect(await nyx.session.validateToken(unknownToken)).toBeNull();
		expect(adapter.calls).toContain("findSessionWithUserById");
	});

	test("returns null for a wrong secret", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token } = expectResult(await nyx.session.create("user-1", {}));
		const [id] = token.split(".") as [string];
		const wrongToken = `${id}.${"b".repeat(32)}`;
		expect(await nyx.session.validateToken(wrongToken)).toBeNull();
		expect(adapter.sessions.has(id)).toBe(true);
	});

	test("deletes an expired session", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token, value } = expectResult(await nyx.session.create("user-1", {}));
		advance(INACTIVITY_TIMEOUT.milliseconds());

		expect(await nyx.session.validateToken(token)).toBeNull();
		expect(adapter.sessions.has(value.id)).toBe(false);
	});

	test("refreshes lastVerifiedAt once the activity check interval has elapsed", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token, value } = expectResult(await nyx.session.create("user-1", {}));
		advance(ACTIVITY_CHECK_INTERVAL.milliseconds());

		const result = await nyx.session.validateToken(token);
		expect(result).not.toBeNull();
		const refreshed = adapter.sessions.get(value.id);
		expect(refreshed?.lastVerifiedAt.getTime()).toBe(nowMs);
		expect(adapter.calls).toContain("updateSessionById");
	});

	test("does not refresh lastVerifiedAt before the activity check interval", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token, value } = expectResult(await nyx.session.create("user-1", {}));
		advance(ACTIVITY_CHECK_INTERVAL.milliseconds() - 1);

		const result = await nyx.session.validateToken(token);
		expect(result).not.toBeNull();
		const notRefreshed = adapter.sessions.get(value.id);
		expect(notRefreshed?.lastVerifiedAt.getTime()).toBe(BASE_TIME.getTime());
		expect(adapter.calls).not.toContain("updateSessionById");
	});

	test("mapped attributes cannot override base fields", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = new Nyx({
			adapter,
			session: {
				inactivityTimeout: INACTIVITY_TIMEOUT,
				activityCheckInterval: ACTIVITY_CHECK_INTERVAL,
				mapSessionAttributes: (attributes) => ({
					...attributes,
					id: "spoofed",
					userId: "spoofed",
					createdAt: new Date(0),
					lastVerifiedAt: new Date(0),
				}),
			},
			user: { mapUserAttributes: (attributes) => attributes },
		});

		const { token, value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		const { session } = expectResult(await nyx.session.validateToken(token));
		expect(session.id).toBe(value.id);
		expect(session.userId).toBe("user-1");
		expect(session.createdAt.getTime()).toBe(BASE_TIME.getTime());
		expect(session.lastVerifiedAt.getTime()).toBe(BASE_TIME.getTime());
	});

	test("still returns the session when the lastVerifiedAt refresh throws", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token, value } = expectResult(await nyx.session.create("user-1", {}));
		advance(ACTIVITY_CHECK_INTERVAL.milliseconds());
		adapter.fail("updateSessionById");

		const { session } = expectResult(await nyx.session.validateToken(token));
		expect(session.id).toBe(value.id);
		expect(session.lastVerifiedAt.getTime()).toBe(BASE_TIME.getTime());
		expect(adapter.calls).toContain("updateSessionById");
	});

	test("still returns null when deleting an expired session throws", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token } = expectResult(await nyx.session.create("user-1", {}));
		advance(INACTIVITY_TIMEOUT.milliseconds());
		adapter.fail("deleteSessionById");

		expect(await nyx.session.validateToken(token)).toBeNull();
		expect(adapter.calls).toContain("deleteSessionById");
	});

	test("hashes the secret even when the session is not found", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);
		const spy = spyOn(crypto, "hashSecret");
		try {
			expect(await nyx.session.validateToken(`${"a".repeat(32)}.${"b".repeat(32)}`)).toBeNull();
			expect(spy).toHaveBeenCalledTimes(1);
		} finally {
			spy.mockRestore();
		}
	});

	test("throws the adapter error when the adapter fails", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		adapter.fail("findSessionWithUserById");
		const nyx = createNyx(adapter);

		await expect(nyx.session.validateToken(`${"a".repeat(32)}.${"a".repeat(32)}`)).rejects.toThrow("mock failure");
	});
});

describe("nyx.session.invalidate", () => {
	test("deletes the session and reports whether it existed", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { value } = expectResult(await nyx.session.create("user-1", {}));
		expect(await nyx.session.invalidate("user-1", value.id)).toBe(true);
		expect(adapter.sessions.has(value.id)).toBe(false);
		expect(await nyx.session.invalidate("user-1", value.id)).toBe(false);
	});

	test("does not delete a session that belongs to another user", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		await seedUser(adapter, "user-2");
		const nyx = createNyx(adapter);

		const { value } = expectResult(await nyx.session.create("user-1", {}));
		expect(await nyx.session.invalidate("user-2", value.id)).toBe(false);
		expect(adapter.sessions.has(value.id)).toBe(true);
	});
});

describe("nyx.session.invalidateAll", () => {
	test("deletes all of a user's sessions", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { value: first } = expectResult(await nyx.session.create("user-1", {}));
		await nyx.session.create("user-1", {});
		expect(await nyx.session.invalidateAll("user-1")).toBe(true);
		expect(adapter.sessions.has(first.id)).toBe(false);
		expect(adapter.sessions.size).toBe(0);
		expect(await nyx.session.invalidateAll("user-1")).toBe(false);
	});
});

describe("nyx.session.updateAttributes", () => {
	test("updates attributes and strips reserved keys", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		const result = await nyx.session.updateAttributes("user-1", value.id, {
			ipAddress: "5.5.5.5",
			userId: "attacker",
			secretHash: "x",
			id: "attacker",
		});
		expect(result).toBe(true);

		const stored = adapter.sessions.get(value.id);
		expect(stored).toBeDefined();
		expect(stored?.attributes).toEqual({ ipAddress: "5.5.5.5" });
		expect(stored?.userId).toBe("user-1");
		expect(stored?.id).toBe(value.id);
	});

	test("throws the adapter error when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("updateSessionById");
		const nyx = createNyx(adapter);

		await expect(nyx.session.updateAttributes("user-1", "session-1", { ipAddress: "1.1.1.1" })).rejects.toThrow("mock failure");
	});

	test("does not update a session of another user", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		await seedUser(adapter, "user-2");
		const nyx = createNyx(adapter);

		const { value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		expect(await nyx.session.updateAttributes("user-2", value.id, { ipAddress: "6.6.6.6" })).toBe(false);
		expect(adapter.sessions.get(value.id)?.attributes).toEqual({ ipAddress: "1.2.3.4" });
	});

	test("returns false when there is nothing to write", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		expect(await nyx.session.updateAttributes("user-1", value.id, { ipAddress: undefined })).toBe(false);
	});
});

describe("nyx.session.invalidateExpiredSessions", () => {
	test("deletes only sessions older than the inactivity timeout", async () => {
		const adapter = new MockAdapter({
			sessions: [
				makeSession("expired-old", "user-1", BASE_TIME.getTime() - 20 * 60_000),
				makeSession("expired-boundary", "user-1", BASE_TIME.getTime() - INACTIVITY_TIMEOUT.milliseconds()),
				makeSession("active", "user-1", BASE_TIME.getTime() - 5 * 60_000),
			],
			users: [{ id: "user-1", attributes: {} }],
		});
		const nyx = createNyx(adapter);

		const count = await nyx.session.invalidateExpiredSessions();
		expect(count).toBe(2);
		expect(adapter.sessions.has("expired-old")).toBe(false);
		expect(adapter.sessions.has("expired-boundary")).toBe(false);
		expect(adapter.sessions.has("active")).toBe(true);
	});

	test("throws the adapter error when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("deleteExpiredSessions");
		const nyx = createNyx(adapter);

		await expect(nyx.session.invalidateExpiredSessions()).rejects.toThrow("mock failure");
	});
});
