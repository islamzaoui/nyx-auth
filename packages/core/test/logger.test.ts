import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Logger } from "../src";
import { Nyx, TimeSpan } from "../src";
import type { TestNyx } from "./utils/mock-adapter";
import { MockAdapter } from "./utils/mock-adapter";

let entries: unknown[][] = [];
let adapter: MockAdapter;

const recorder: Logger = {
	debug: (...args) => entries.push(["debug", ...args]),
	warn: (...args) => entries.push(["warn", ...args]),
};

function advance(timeSpan: TimeSpan) {
	setSystemTime(Date.now() + timeSpan.milliseconds());
}

function createNyx(logger?: Logger): TestNyx {
	return new Nyx({
		adapter,
		logger,
		session: {
			inactivityTimeout: new TimeSpan(10, "m"),
			activityCheckInterval: new TimeSpan(1, "m"),
			mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }),
		},
		user: {
			mapUserAttributes: (attributes) => ({ email: attributes.email }),
		},
	});
}

beforeEach(() => {
	setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
	entries = [];
	adapter = new MockAdapter({ users: [{ id: "user-1", attributes: { email: "a@b.c" } }] });
});

afterEach(() => {
	setSystemTime();
});

describe("logger", () => {
	test("logs why a token was rejected, without its secret", async () => {
		const nyx = createNyx(recorder);
		const { token, value } = await nyx.session.create("user-1", {});
		const secret = token.slice(token.indexOf(".") + 1);
		const wrongSecret = "a".repeat(52);

		expect(await nyx.session.validateToken("nope")).toBeNull();
		expect(await nyx.session.validateToken(`${"a".repeat(32)}.${secret}`)).toBeNull();
		expect(await nyx.session.validateToken(`${value.id}.${wrongSecret}`)).toBeNull();
		advance(new TimeSpan(11, "m"));
		expect(await nyx.session.validateToken(token)).toBeNull();

		expect(entries).toEqual([
			["debug", "Nyx: session token rejected: malformed"],
			["debug", `Nyx: session token rejected: session or user not found (session ${"a".repeat(32)})`],
			["debug", `Nyx: session token rejected: wrong secret (session ${value.id})`],
			["debug", `Nyx: session token rejected: session expired (session ${value.id})`],
		]);
		const logged = JSON.stringify(entries);
		expect(logged).not.toContain(secret);
		expect(logged).not.toContain(wrongSecret);
	});

	test("warns when refreshing lastVerifiedAt fails", async () => {
		const nyx = createNyx(recorder);
		const { token, value } = await nyx.session.create("user-1", {});
		adapter.fail("updateSessionbyId");
		advance(new TimeSpan(2, "m"));

		expect(await nyx.session.validateToken(token)).not.toBeNull();
		expect(entries).toEqual([["warn", expect.stringContaining(`failed to refresh lastVerifiedAt (session ${value.id})`)]]);
		expect(entries[0]?.[1]).toContain("mock failure for updateSessionbyId");
	});

	test("warns when deleting an expired session fails", async () => {
		const nyx = createNyx(recorder);
		const { token, value } = await nyx.session.create("user-1", {});
		adapter.fail("deleteSessionById");
		advance(new TimeSpan(11, "m"));

		expect(await nyx.session.validateToken(token)).toBeNull();
		expect(entries).toEqual([
			["warn", expect.stringContaining(`failed to delete an expired session (session ${value.id})`)],
			["debug", expect.stringContaining("session expired")],
		]);
		expect(entries[0]?.[1]).toContain("mock failure for deleteSessionById");
	});

	test("a throwing logger does not change the result", async () => {
		const fail = () => {
			throw new Error("logger failure");
		};
		const nyx = createNyx({ debug: fail, warn: fail });
		const { token } = await nyx.session.create("user-1", {});
		adapter.fail("updateSessionbyId");
		advance(new TimeSpan(2, "m"));

		expect(await nyx.session.validateToken("nope")).toBeNull();
		expect(await nyx.session.validateToken(token)).not.toBeNull();
	});

	test("accepts console", () => {
		expect(() => createNyx(console)).not.toThrow();
	});
});
