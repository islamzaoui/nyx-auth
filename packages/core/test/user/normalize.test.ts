import { describe, expect, test } from "bun:test";

import { Nyx, NyxError } from "../../src";
import { MockAdapter } from "../utils/mock-adapter";

function setup(email: (value: unknown) => string = (value) => String(value).trim().toLowerCase()) {
	const adapter = new MockAdapter();
	const nyx = new Nyx({
		adapter,
		session: { mapSessionAttributes: () => ({}) },
		user: { createId: () => "user-1", normalize: { email }, mapUserAttributes: ({ email }) => ({ email }) },
	});
	return { adapter, nyx };
}

describe("user.normalize", () => {
	test("applies to stored and looked up values", async () => {
		const { nyx, adapter } = setup();

		await nyx.user.create({ email: " A@b.C ", name: "Ada" });
		expect(adapter.users.get("user-1")?.attributes).toEqual({ email: "a@b.c", name: "Ada" });
		expect(await nyx.user.findUnique("email", "A@B.C")).toEqual({ id: "user-1", email: "a@b.c" });
		expect((await nyx.user.raw.findUnique("email", "A@B.C"))?.id).toBe("user-1");

		await nyx.user.updateAttributes("user-1", { email: "NEW@b.c" });
		expect(adapter.users.get("user-1")?.attributes.email).toBe("new@b.c");
	});

	test("skips missing, undefined and null values", async () => {
		const { nyx, adapter } = setup();
		await nyx.user.create({ email: "a@b.c" });

		await nyx.user.updateAttributes("user-1", { name: "Ada" });
		await nyx.user.updateAttributes("user-1", { email: undefined });
		expect(adapter.users.get("user-1")?.attributes).toEqual({ email: "a@b.c", name: "Ada" });
		await nyx.user.updateAttributes("user-1", { email: null });
		expect(adapter.users.get("user-1")?.attributes.email).toBeNull();
	});

	test("does not modify the attributes it is given", async () => {
		const attributes = { email: "A@B.C" };
		await setup().nyx.user.create(attributes);

		expect(attributes).toEqual({ email: "A@B.C" });
	});

	test("throws a NyxError when a function throws", async () => {
		const { nyx } = setup(() => {
			throw new Error("invalid");
		});

		for (const call of [nyx.user.create({ email: "a" }), nyx.user.findUnique("email", "a"), nyx.user.raw.findUnique("email", "a")]) {
			expect(NyxError.is("UNEXPECTED_ERROR", await call.catch((error: unknown) => error))).toBe(true);
		}
	});
});
