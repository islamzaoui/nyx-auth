import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { DatabaseSession } from "../../src";
import { Nyx, TimeSpan } from "../../src";
import { hashSecret } from "../../src/session/crypto";
import type { TestNyx } from "../utils/mock-adapter";
import { expectResult, MockAdapter } from "../utils/mock-adapter";

const BASE_TIME = new Date("2026-01-01T00:00:00.000Z");
const INACTIVITY_TIMEOUT = new TimeSpan(10, "m");
const ACTIVITY_CHECK_INTERVAL = new TimeSpan(1, "m");
const SESSION_TOKEN_PATTERN = /^[a-kmnp-z2-9]{32}\.[a-kmnp-z2-9]{52}$/;

const advance = (ms: number) => {
	setSystemTime(Date.now() + ms);
};

beforeEach(() => {
	setSystemTime(BASE_TIME);
});

afterEach(() => {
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

describe("nyx.session.create", () => {
	test("returns a well-formed token and stores the secret hash", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token, value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		expect(token).toMatch(SESSION_TOKEN_PATTERN);

		const [id = "", secret = ""] = token.split(".");
		const stored = adapter.sessions.get(id);
		expect(stored).toBeDefined();
		expect(stored?.userId).toBe("user-1");
		expect(stored?.secretHash).toEqual(await hashSecret(secret));

		expect(value).toEqual({
			ipAddress: "1.2.3.4",
			id,
			createdAt: BASE_TIME,
			lastVerifiedAt: BASE_TIME,
			user: { id: "user-1", email: "a@b.c" },
		});
		expect("secretHash" in value).toBe(false);
	});

	test("throws a NyxError when the adapter fails", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		adapter.fail("insertSession");
		const nyx = createNyx(adapter);

		await expect(nyx.session.create("user-1", {})).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
	});

	test("rejects an unknown user without storing a session", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);

		await expect(nyx.session.create("missing", {})).rejects.toMatchObject({ name: "NyxError", code: "USER_NOT_FOUND" });
		expect(adapter.sessions.size).toBe(0);
	});
});

describe("nyx.session.validateToken", () => {
	test("returns the session with its user for a valid token", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token, value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		// The exact shape, so a leaked `userId` or `secretHash` fails the test
		expect(await nyx.session.validateToken(token)).toEqual({
			ipAddress: "1.2.3.4",
			id: value.id,
			createdAt: BASE_TIME,
			lastVerifiedAt: BASE_TIME,
			user: { id: "user-1", email: "a@b.c" },
		});
	});

	test("accepts the 32 character secrets of older versions", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const id = "a".repeat(32);
		const secret = "b".repeat(32);
		await adapter.insertSession({ ...makeSession(id, "user-1", Date.now()), secretHash: await hashSecret(secret) });

		expect(await nyx.session.validateToken(`${id}.${secret}`)).toMatchObject({ id });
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
		const [id = ""] = token.split(".");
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
		expect(refreshed?.lastVerifiedAt.getTime()).toBe(Date.now());
		expect(adapter.calls).toContain("updateSessionbyId");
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
		expect(adapter.calls).not.toContain("updateSessionbyId");
	});

	test("keeps the session valid when refreshing lastVerifiedAt fails", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token } = await nyx.session.create("user-1", {});
		advance(ACTIVITY_CHECK_INTERVAL.milliseconds());
		adapter.fail("updateSessionbyId");

		const session = expectResult(await nyx.session.validateToken(token));
		expect(session.lastVerifiedAt).toEqual(BASE_TIME);
	});

	test("returns null for an expired session when deleting it fails", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { token } = await nyx.session.create("user-1", {});
		advance(INACTIVITY_TIMEOUT.milliseconds());
		adapter.fail("deleteSessionById");

		expect(await nyx.session.validateToken(token)).toBeNull();
	});

	test("mapped attributes cannot override base fields", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = new Nyx({
			adapter,
			session: {
				inactivityTimeout: INACTIVITY_TIMEOUT,
				activityCheckInterval: ACTIVITY_CHECK_INTERVAL,
				mapSessionAttributes: (): object => ({
					id: "spoofed",
					createdAt: new Date(0),
					lastVerifiedAt: new Date(0),
					user: { id: "spoofed" },
				}),
			},
			user: { mapUserAttributes: (): object => ({ id: "spoofed" }) },
		});

		const { token, value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		expect(await nyx.session.validateToken(token)).toEqual({
			id: value.id,
			createdAt: BASE_TIME,
			lastVerifiedAt: BASE_TIME,
			user: { id: "user-1" },
		});
	});

	test("throws a NyxError when the adapter fails", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		adapter.fail("findSessionWithUserById");
		const nyx = createNyx(adapter);

		await expect(nyx.session.validateToken(`${"a".repeat(32)}.${"a".repeat(32)}`)).rejects.toMatchObject({
			name: "NyxError",
			code: "ADAPTER_ERROR",
		});
	});
});

describe("nyx.session.invalidate", () => {
	test("deletes the session and reports whether it existed", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { value } = expectResult(await nyx.session.create("user-1", {}));
		expect(await nyx.session.invalidate(value.id)).toBe(true);
		expect(adapter.sessions.has(value.id)).toBe(false);
		expect(await nyx.session.invalidate(value.id)).toBe(false);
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

describe("session.absoluteTimeout", () => {
	const ABSOLUTE_TIMEOUT = new TimeSpan(10, "m");

	function createAbsoluteNyx(adapter: MockAdapter): TestNyx {
		return new Nyx({
			adapter,
			session: {
				absoluteTimeout: ABSOLUTE_TIMEOUT,
				activityCheckInterval: ACTIVITY_CHECK_INTERVAL,
				mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }),
			},
			user: { mapUserAttributes: (attributes) => ({ email: attributes.email }) },
		});
	}

	test("expires a session that is still being used", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createAbsoluteNyx(adapter);
		const { token, value } = await nyx.session.create("user-1", {});

		advance(ABSOLUTE_TIMEOUT.milliseconds() - 1);
		const session = expectResult(await nyx.session.validateToken(token));
		expect(session.lastVerifiedAt).toEqual(new Date());

		advance(1);
		expect(await nyx.session.validateToken(token)).toBeNull();
		expect(adapter.sessions.has(value.id)).toBe(false);
	});

	test("invalidateExpiredSessions deletes sessions by their creation date", async () => {
		const createdAt = (ms: number) => new Date(BASE_TIME.getTime() - ms);
		const adapter = new MockAdapter({
			sessions: [
				{ ...makeSession("expired", "user-1", BASE_TIME.getTime()), createdAt: createdAt(ABSOLUTE_TIMEOUT.milliseconds()) },
				{ ...makeSession("active", "user-1", BASE_TIME.getTime()), createdAt: createdAt(ABSOLUTE_TIMEOUT.milliseconds() - 1) },
			],
		});

		expect(await createAbsoluteNyx(adapter).session.invalidateExpiredSessions()).toBe(1);
		expect([...adapter.sessions.keys()]).toEqual(["active"]);
	});

	const mappers = {
		session: { mapSessionAttributes: () => ({}) },
		user: { mapUserAttributes: () => ({}) },
	};

	test("can be shorter than the activity check interval", () => {
		const session = { ...mappers.session, absoluteTimeout: new TimeSpan(5, "m") };
		expect(() => new Nyx({ ...mappers, adapter: new MockAdapter(), session })).not.toThrow();
	});

	test("must be greater than zero", () => {
		const session = { ...mappers.session, absoluteTimeout: new TimeSpan(0, "m") };
		expect(() => new Nyx({ ...mappers, adapter: new MockAdapter(), session })).toThrow("absoluteTimeout must be greater than zero");
	});

	test("must be greater than inactivityTimeout", () => {
		const session = {
			...mappers.session,
			inactivityTimeout: INACTIVITY_TIMEOUT,
			absoluteTimeout: INACTIVITY_TIMEOUT,
			activityCheckInterval: ACTIVITY_CHECK_INTERVAL,
		};
		expect(() => new Nyx({ ...mappers, adapter: new MockAdapter(), session })).toThrow("inactivityTimeout must be less than");
	});
});

describe("session.absoluteTimeout with session.inactivityTimeout", () => {
	function createCombinedNyx(adapter: MockAdapter): TestNyx {
		return new Nyx({
			adapter,
			session: {
				inactivityTimeout: INACTIVITY_TIMEOUT,
				absoluteTimeout: new TimeSpan(15, "m"),
				activityCheckInterval: ACTIVITY_CHECK_INTERVAL,
				mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }),
			},
			user: { mapUserAttributes: (attributes) => ({ email: attributes.email }) },
		});
	}

	test("expires an unused session after the inactivity timeout", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createCombinedNyx(adapter);
		const { token } = await nyx.session.create("user-1", {});

		advance(INACTIVITY_TIMEOUT.milliseconds());
		expect(await nyx.session.validateToken(token)).toBeNull();
	});

	test("expires a used session after the absolute timeout", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createCombinedNyx(adapter);
		const { token } = await nyx.session.create("user-1", {});

		advance(8 * 60_000);
		expect(await nyx.session.validateToken(token)).not.toBeNull();
		advance(7 * 60_000 - 1);
		expect(await nyx.session.validateToken(token)).not.toBeNull();
		advance(1);
		expect(await nyx.session.validateToken(token)).toBeNull();
	});

	test("invalidateExpiredSessions deletes sessions past either timeout", async () => {
		const minutesAgo = (minutes: number) => BASE_TIME.getTime() - minutes * 60_000;
		const adapter = new MockAdapter({
			sessions: [
				makeSession("inactive", "user-1", minutesAgo(10)),
				{ ...makeSession("old", "user-1", minutesAgo(0)), createdAt: new Date(minutesAgo(15)) },
				{ ...makeSession("active", "user-1", minutesAgo(9)), createdAt: new Date(minutesAgo(14)) },
			],
		});

		expect(await createCombinedNyx(adapter).session.invalidateExpiredSessions()).toBe(2);
		expect([...adapter.sessions.keys()]).toEqual(["active"]);
	});
});

describe("nyx.session.updateAttributes", () => {
	test("updates attributes and strips reserved keys", async () => {
		const adapter = new MockAdapter();
		await seedUser(adapter);
		const nyx = createNyx(adapter);

		const { value } = expectResult(await nyx.session.create("user-1", { ipAddress: "1.2.3.4" }));
		const result = await nyx.session.updateAttributes(value.id, {
			ipAddress: "5.5.5.5",
			userId: "attacker",
			secretHash: "x",
			id: "attacker",
		});
		expect(result).toBeUndefined();

		const stored = adapter.sessions.get(value.id);
		expect(stored).toBeDefined();
		expect(stored?.attributes).toEqual({ ipAddress: "5.5.5.5" });
		expect(stored?.userId).toBe("user-1");
		expect(stored?.id).toBe(value.id);
	});

	test("throws a NyxError when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("updateSessionbyId");
		const nyx = createNyx(adapter);

		await expect(nyx.session.updateAttributes("session-1", { ipAddress: "1.1.1.1" })).rejects.toMatchObject({
			name: "NyxError",
			code: "ADAPTER_ERROR",
		});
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

	test("throws a NyxError when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("deleteExpiredSessions");
		const nyx = createNyx(adapter);

		await expect(nyx.session.invalidateExpiredSessions()).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
	});
});
