import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { AccessTokenOptions, Logger } from "../../src";
import { Nyx, TimeSpan } from "../../src";
import { Jwt } from "../../src/jwt/jwt";
import { expectResult, MockAdapter } from "../utils/mock-adapter";

const BASE_TIME = new Date("2026-01-01T00:00:00.123Z");
const SECRET = "0123456789abcdef0123456789abcdef";
const MINUTE = 60_000;

beforeEach(() => {
	setSystemTime(BASE_TIME);
});

afterEach(() => {
	setSystemTime();
});

const advance = (ms: number) => {
	setSystemTime(Date.now() + ms);
};

interface Options {
	accessToken?: Partial<AccessTokenOptions>;
	inactivityTimeout?: TimeSpan;
	absoluteTimeout?: TimeSpan;
	logger?: Logger;
}

function createNyx(adapter: MockAdapter, { accessToken, logger, ...timeouts }: Options = {}) {
	return new Nyx({
		adapter,
		logger,
		session: {
			...timeouts,
			activityCheckInterval: new TimeSpan(1, "m"),
			accessToken: { key: { secret: SECRET }, ...accessToken },
			mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress, seenAt: new Date(0) }),
		},
		user: { mapUserAttributes: (attributes) => ({ email: attributes.email }) },
	});
}

async function setup(options?: Options) {
	const adapter = new MockAdapter();
	await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", passwordHash: "hash" } });
	const nyx = createNyx(adapter, options);
	const { token, value } = await nyx.session.create("user-1", { ipAddress: "1.2.3.4" });
	adapter.calls = [];
	return { adapter, nyx, token, value };
}

function decodeClaims(accessToken: string) {
	return JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString());
}

describe("nyx.session.createAccessToken", () => {
	test("holds the mapped session only", async () => {
		const { nyx, value } = await setup({ accessToken: { issuer: "https://a.b", audience: "api" } });
		const iat = Math.floor(BASE_TIME.getTime() / 1000);

		expect(decodeClaims(await nyx.session.createAccessToken(value))).toEqual({
			iss: "https://a.b",
			aud: "api",
			sub: "user-1",
			sid: value.id,
			iat,
			exp: iat + 5 * 60,
			session: {
				id: value.id,
				ipAddress: "1.2.3.4",
				seenAt: "1970-01-01T00:00:00.000Z",
				createdAt: BASE_TIME.toISOString(),
				lastVerifiedAt: BASE_TIME.toISOString(),
				user: { id: "user-1", email: "a@b.c" },
			},
		});
	});

	test.each([{ inactivityTimeout: new TimeSpan(10, "m") }, { absoluteTimeout: new TimeSpan(10, "m") }])(
		"never outlives the session: %p",
		async (timeouts) => {
			const { nyx, value } = await setup(timeouts);
			advance(8 * MINUTE);
			const { exp } = decodeClaims(await nyx.session.createAccessToken(value));
			expect(exp).toBe(Math.floor((BASE_TIME.getTime() + 10 * MINUTE) / 1000));
		}
	);
});

describe("nyx.session.verifyAccessToken", () => {
	test("returns the session without using the adapter", async () => {
		const { adapter, nyx, value } = await setup();
		const accessToken = await nyx.session.createAccessToken(value);

		// The dates of attributes became strings, those of nyx-auth didn't
		expect(await nyx.session.verifyAccessToken(accessToken)).toEqual({ ...value, seenAt: "1970-01-01T00:00:00.000Z" });
		expect(adapter.calls).toEqual([]);
	});

	test("returns null once expired", async () => {
		const { nyx, value } = await setup({ accessToken: { expiresIn: new TimeSpan(1, "m") } });
		const accessToken = await nyx.session.createAccessToken(value);

		advance(MINUTE - 1000);
		expect(await nyx.session.verifyAccessToken(accessToken)).not.toBeNull();
		advance(1000);
		expect(await nyx.session.verifyAccessToken(accessToken)).toBeNull();
	});

	test("returns null for session tokens and tokens of other instances", async () => {
		const messages: string[] = [];
		const { adapter, nyx, token, value } = await setup({ logger: { debug: (message) => messages.push(message), warn: () => {} } });
		const other = createNyx(adapter, { accessToken: { key: { secret: SECRET.toUpperCase() } } });
		const accessToken = await other.session.createAccessToken(value);

		expect(await nyx.session.verifyAccessToken(token)).toBeNull();
		expect(await nyx.session.verifyAccessToken(accessToken)).toBeNull();
		expect(messages).toEqual(["Nyx: access token rejected: malformed", "Nyx: access token rejected: wrong signature"]);
	});

	test("returns null for another issuer or audience", async () => {
		const { adapter, nyx, value } = await setup({ accessToken: { issuer: "a", audience: "b" } });
		for (const accessToken of [
			{ issuer: "x", audience: "b" },
			{ issuer: "a", audience: "x" },
		]) {
			const other = createNyx(adapter, { accessToken });
			expect(await nyx.session.verifyAccessToken(await other.session.createAccessToken(value))).toBeNull();
		}
	});

	test("returns null for other JWTs signed with the same key", async () => {
		const { nyx, value } = await setup();
		const jwt = new Jwt({ secret: SECRET });
		const claims = { exp: Math.floor(Date.now() / 1000) + 60, sub: "user-1", sid: value.id };

		expect(await nyx.session.verifyAccessToken(await jwt.sign({ ...claims, session: value }))).not.toBeNull();
		for (const invalid of [
			claims,
			{ ...claims, session: value, sub: "user-2" },
			{ ...claims, session: value, sid: "other" },
			{ ...claims, session: { ...value, createdAt: "invalid" } },
		]) {
			expect(await nyx.session.verifyAccessToken(await jwt.sign(invalid))).toBeNull();
		}
	});
});

describe("nyx.session.refresh", () => {
	test("returns a new access token with the current user", async () => {
		const { nyx, token, value } = await setup();
		await nyx.user.updateAttributes("user-1", { email: "new@b.c" });
		advance(6 * MINUTE);

		const { accessToken, session } = expectResult(await nyx.session.refresh(token));
		expect(session).toEqual({ ...value, lastVerifiedAt: new Date(), user: { id: "user-1", email: "new@b.c" } });
		expect(await nyx.session.verifyAccessToken(accessToken)).toMatchObject({ id: value.id, user: { email: "new@b.c" } });
	});

	test("returns null for an invalidated session, an expired one or an access token", async () => {
		const { nyx, token, value } = await setup();
		expect(await nyx.session.refresh(await nyx.session.createAccessToken(value))).toBeNull();

		await nyx.session.invalidate(value.id);
		expect(await nyx.session.refresh(token)).toBeNull();

		const expired = await nyx.session.create("user-1", {});
		advance(new TimeSpan(10, "d").milliseconds());
		expect(await nyx.session.refresh(expired.token)).toBeNull();
	});

	test("throws a NyxError when the adapter fails", async () => {
		const { adapter, nyx, token } = await setup();
		adapter.fail("findSessionWithUserById");
		await expect(nyx.session.refresh(token)).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
	});
});

describe("session.accessToken", () => {
	test("is required by the access token methods", async () => {
		const { adapter, token, value } = await setup();
		const nyx = new Nyx({
			adapter,
			session: { mapSessionAttributes: () => ({}) },
			user: { mapUserAttributes: () => ({}) },
		});
		const disabled = { name: "NyxError", code: "ACCESS_TOKENS_DISABLED" };

		await expect(nyx.session.createAccessToken(value)).rejects.toMatchObject(disabled);
		await expect(nyx.session.verifyAccessToken("a.b.c")).rejects.toMatchObject(disabled);
		await expect(nyx.session.refresh(token)).rejects.toMatchObject(disabled);
		expect(adapter.calls).toEqual([]);
	});

	test("validates its options", () => {
		const create = (options: Options) => () => createNyx(new MockAdapter(), options);

		expect(create({ accessToken: { key: { secret: "short" } } })).toThrow(expect.objectContaining({ name: "NyxError", code: "JWT_ERROR" }));
		expect(create({ accessToken: { expiresIn: new TimeSpan(999, "ms") } })).toThrow("at least one second");
		expect(create({ inactivityTimeout: new TimeSpan(5, "m") })).toThrow("less than session.inactivityTimeout");
		expect(create({ absoluteTimeout: new TimeSpan(5, "m") })).toThrow("less than session.absoluteTimeout");
	});
});
