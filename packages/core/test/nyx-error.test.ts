import { describe, expect, test } from "bun:test";
import { AdapterError, Nyx, NyxError, TimeSpan } from "../src";
import { MockAdapter } from "./utils/mock-adapter";

function errorOf(fn: () => unknown): unknown {
	try {
		fn();
	} catch (caught) {
		return caught;
	}
	return undefined;
}

const base = {
	session: { mapSessionAttributes: () => ({}) },
	user: { mapUserAttributes: () => ({}) },
};

describe("NyxError", () => {
	test("is thrown with code INVALID_OPTIONS for a non-positive inactivityTimeout", () => {
		const error = errorOf(
			() => new Nyx({ ...base, adapter: new MockAdapter(), session: { ...base.session, inactivityTimeout: new TimeSpan(0, "s") } })
		);
		expect(error).toBeInstanceOf(NyxError);
		expect((error as NyxError).code).toBe("INVALID_OPTIONS");
	});

	test("is thrown with code INVALID_OPTIONS when the check interval is not below the timeout", () => {
		const error = errorOf(
			() =>
				new Nyx({
					...base,
					adapter: new MockAdapter(),
					session: { ...base.session, inactivityTimeout: new TimeSpan(1, "h"), activityCheckInterval: new TimeSpan(1, "h") },
				})
		);
		expect(error).toBeInstanceOf(NyxError);
		expect((error as NyxError).code).toBe("INVALID_OPTIONS");
	});

	test("is an Error with a name and message", () => {
		const error = new NyxError("INVALID_OPTIONS", "bad");
		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe("NyxError");
		expect(error.message).toBe("bad");
	});
});

describe("AdapterError", () => {
	test("is an Error with a name, code and message, distinct from NyxError", () => {
		const error = new AdapterError("INSERT_NOT_RETURNED", "bad");
		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(NyxError);
		expect(error.name).toBe("AdapterError");
		expect(error.code).toBe("INSERT_NOT_RETURNED");
		expect(error.message).toBe("bad");
	});
});
