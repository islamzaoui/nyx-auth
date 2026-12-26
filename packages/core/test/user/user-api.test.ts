import { describe, expect, test } from "bun:test";

import { AdapterError, Nyx, NyxError } from "../../src";
import type { TestNyx } from "../utils/mock-adapter";
import { MockAdapter } from "../utils/mock-adapter";

function createNyx(adapter: MockAdapter, createId: () => string = () => "generated-id"): TestNyx {
	return new Nyx({
		adapter,
		session: {
			mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }),
		},
		user: {
			createId,
			mapUserAttributes: (attributes) => ({ email: attributes.email }),
		},
	});
}

async function seedSession(adapter: MockAdapter, id: string, userId: string) {
	await adapter.insertSession({
		id,
		userId,
		secretHash: new Uint8Array(32),
		createdAt: new Date("2026-01-01T00:00:00.000Z"),
		lastVerifiedAt: new Date("2026-01-01T00:00:00.000Z"),
		attributes: {},
	});
}

describe("nyx.user.create", () => {
	test("stores attributes and returns only the mapped shape", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);

		const result = await nyx.user.create({ email: "a@b.c", passwordHash: "hash" });
		expect(result).toEqual({ id: "generated-id", email: "a@b.c" });

		const stored = adapter.users.get("generated-id");
		expect(stored).toBeDefined();
		expect(stored?.attributes).toEqual({ email: "a@b.c", passwordHash: "hash" });
	});

	test("uses the custom id generator", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter, () => "custom-id");

		const result = await nyx.user.create({ email: "a@b.c" });
		expect(result).toEqual({ id: "custom-id", email: "a@b.c" });
	});

	test("ignores a spoofed id in the attributes", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);

		const result = await nyx.user.create({ id: "spoofed", email: "a@b.c" });
		expect(result).toEqual({ id: "generated-id", email: "a@b.c" });
	});

	test("throws a NyxError when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("insertUser");
		const nyx = createNyx(adapter);

		await expect(nyx.user.create({ email: "a@b.c" })).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
	});
});

describe("NyxError", () => {
	test("is() matches only a NyxError with the given code", () => {
		const error: unknown = new NyxError({ code: "USER_ALREADY_EXISTS" });

		expect(NyxError.is("USER_ALREADY_EXISTS", error)).toBe(true);
		expect(NyxError.is("ADAPTER_ERROR", error)).toBe(false);
		expect(NyxError.is("USER_ALREADY_EXISTS", { code: "USER_ALREADY_EXISTS" })).toBe(false);
		expect(NyxError.is("USER_ALREADY_EXISTS", undefined)).toBe(false);
	});

	test("translates the adapter's code for each operation and keeps its error as the cause", async () => {
		const adapter = new MockAdapter();
		const duplicate = new AdapterError({ operation: "test", code: "UNIQUE_VIOLATION", cause: new Error("duplicate") });
		const referenced = new AdapterError({ operation: "test", code: "FOREIGN_KEY_VIOLATION", cause: new Error("referenced") });
		const nyx = createNyx(adapter);

		adapter.insertUser = () => Promise.reject(duplicate);
		await expect(nyx.user.create({ email: "a@b.c" })).rejects.toMatchObject({ code: "USER_ALREADY_EXISTS", cause: duplicate });

		adapter.updateUserbyId = () => Promise.reject(duplicate);
		await expect(nyx.user.updateAttributes("user-1", { email: "a@b.c" })).rejects.toMatchObject({ code: "USER_ALREADY_EXISTS", cause: duplicate });

		adapter.deleteUserById = () => Promise.reject(referenced);
		await expect(nyx.user.delete("user-1")).rejects.toMatchObject({ code: "USER_IN_USE", cause: referenced });
	});

	test("uses ADAPTER_ERROR when the adapter's code has no meaning for the operation", async () => {
		const adapter = new MockAdapter();
		const cause = new AdapterError({ operation: "insertUser", code: "FOREIGN_KEY_VIOLATION", cause: new Error("missing") });
		adapter.insertUser = () => Promise.reject(cause);

		await expect(createNyx(adapter).user.create({ email: "a@b.c" })).rejects.toMatchObject({ code: "ADAPTER_ERROR", cause });
	});

	test("uses UNEXPECTED_ERROR when something other than the adapter fails", async () => {
		const cause = new Error("boom");
		const nyx = createNyx(new MockAdapter(), () => {
			throw cause;
		});

		const error = await nyx.user.create({ email: "a@b.c" }).catch((err: unknown) => err);
		expect(error).toBeInstanceOf(NyxError);
		expect(error).toMatchObject({ code: "UNEXPECTED_ERROR", cause });
	});
});

describe("nyx.user.get", () => {
	test("returns the mapped user without sensitive attributes", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", passwordHash: "hash" } });
		const nyx = createNyx(adapter);

		const result = await nyx.user.get("user-1");
		expect(result).toEqual({ id: "user-1", email: "a@b.c" });
	});

	test("returns null for an unknown user", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);

		expect(await nyx.user.get("missing")).toBeNull();
	});

	test("throws a NyxError when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("findUserById");
		const nyx = createNyx(adapter);

		await expect(nyx.user.get("user-1")).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
	});
});

describe("nyx.user.findUnique", () => {
	test("returns the mapped user without sensitive attributes", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", passwordHash: "hash" } });
		const nyx = createNyx(adapter);

		expect(await nyx.user.findUnique("email", "a@b.c")).toEqual({ id: "user-1", email: "a@b.c" });
		expect(await nyx.user.findUnique("id", "user-1")).toEqual({ id: "user-1", email: "a@b.c" });
		expect(await nyx.user.findUnique("email", "missing")).toBeNull();
	});
});

describe("nyx.user.raw", () => {
	test("returns the user with every stored attribute", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", passwordHash: "hash" } });
		const nyx = createNyx(adapter);
		const user = { id: "user-1", email: "a@b.c", passwordHash: "hash" };

		expect(await nyx.user.raw.get("user-1")).toEqual(user);
		expect(await nyx.user.raw.findUnique("email", "a@b.c")).toEqual(user);
	});

	test("returns null for an unknown user", async () => {
		const nyx = createNyx(new MockAdapter());

		expect(await nyx.user.raw.get("missing")).toBeNull();
		expect(await nyx.user.raw.findUnique("email", "missing")).toBeNull();
	});

	test("throws a NyxError when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("findUserById");
		const nyx = createNyx(adapter);

		await expect(nyx.user.raw.get("user-1")).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
	});
});

describe.each(["mapped", "raw"])("findUnique errors (%s)", (kind) => {
	test("are NyxErrors telling a non-unique field from a failure", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);
		const api = kind === "raw" ? nyx.user.raw : nyx.user;

		await expect(api.findUnique("role", "admin")).rejects.toMatchObject({ name: "NyxError", code: "FIELD_NOT_UNIQUE" });

		adapter.fail("findUserByUnique");
		await expect(api.findUnique("email", "a@b.c")).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
	});
});

describe("nyx.user.updateAttributes", () => {
	test("updates attributes and ignores the reserved id", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "old@b.c" } });
		const nyx = createNyx(adapter);

		const result = await nyx.user.updateAttributes("user-1", { email: "new@b.c", id: "spoofed" });
		expect(result).toBeUndefined();

		const stored = adapter.users.get("user-1");
		expect(stored).toBeDefined();
		expect(stored?.attributes).toEqual({ email: "new@b.c" });
		expect(stored?.id).toBe("user-1");
	});

	test("throws a NyxError when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("updateUserbyId");
		const nyx = createNyx(adapter);

		await expect(nyx.user.updateAttributes("user-1", { email: "new@b.c" })).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
	});
});

describe("nyx.user.delete", () => {
	test("deletes the user's sessions before the user", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: {} });
		await seedSession(adapter, "session-1", "user-1");
		await seedSession(adapter, "session-2", "user-1");
		const nyx = createNyx(adapter);

		const result = await nyx.user.delete("user-1");
		expect(result).toBeUndefined();
		expect(adapter.users.has("user-1")).toBe(false);
		expect(adapter.sessions.size).toBe(0);
	});

	test("leaves the user untouched when deleting sessions fails", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: {} });
		await seedSession(adapter, "session-1", "user-1");
		adapter.fail("deleteSessionsByUserId");
		const nyx = createNyx(adapter);

		await expect(nyx.user.delete("user-1")).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
		expect(adapter.users.has("user-1")).toBe(true);
		expect(adapter.sessions.has("session-1")).toBe(true);
	});

	test("throws a NyxError when deleting the user fails", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: {} });
		await seedSession(adapter, "session-1", "user-1");
		adapter.fail("deleteUserById");
		const nyx = createNyx(adapter);

		await expect(nyx.user.delete("user-1")).rejects.toMatchObject({ name: "NyxError", code: "ADAPTER_ERROR" });
		expect(adapter.users.has("user-1")).toBe(true);
		expect(adapter.sessions.size).toBe(0);
	});
});
