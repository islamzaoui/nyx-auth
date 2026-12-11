import { describe, expect, test } from "bun:test";
import { AdapterError, Nyx, NyxError } from "../../src";
import { expectResult, MockAdapter } from "../utils/mock-adapter";

function createNyx(adapter: MockAdapter, createId: () => string = () => "generated-id") {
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

describe("nyx.user.getBy", () => {
	test("finds a user by a unique attribute and returns the mapped shape", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", passwordHash: "secret" } });
		const nyx = createNyx(adapter);

		const user = await nyx.user.getBy("email", "a@b.c");
		expect(user).toEqual({ id: "user-1", email: "a@b.c" });
	});

	test("nyx.user.raw.getBy returns the stored attributes, including hidden ones", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", passwordHash: "secret" } });
		const nyx = createNyx(adapter);

		const record = expectResult(await nyx.user.raw.getBy("email", "a@b.c"));
		expect(record).toEqual({ id: "user-1", attributes: { email: "a@b.c", passwordHash: "secret" } });
	});

	test("nyx.user.raw.getBy returns null when no user matches", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);

		expect(await nyx.user.raw.getBy("email", "a@b.c")).toBeNull();
	});

	test("returns null when no user matches", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c" } });
		const nyx = createNyx(adapter);

		expect(await nyx.user.getBy("email", "missing@b.c")).toBeNull();
	});

	test("throws the adapter error on adapter failure", async () => {
		const adapter = new MockAdapter();
		adapter.fail("findUserByUniqueAttribute");
		const nyx = createNyx(adapter);

		await expect(nyx.user.getBy("email", "a@b.c")).rejects.toThrow("mock failure");
	});
});

describe("nyx.user.raw.get", () => {
	test("returns the stored user with every attribute", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: { email: "a@b.c", passwordHash: "secret" } });
		const nyx = createNyx(adapter);

		expect(expectResult(await nyx.user.raw.get("user-1"))).toEqual({
			id: "user-1",
			attributes: { email: "a@b.c", passwordHash: "secret" },
		});
	});

	test("returns null for an unknown id", async () => {
		expect(await createNyx(new MockAdapter()).user.raw.get("missing")).toBeNull();
	});
});

describe("nyx.user.create", () => {
	test("stores attributes and returns only the mapped shape", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);

		const result = await nyx.user.create({ email: "a@b.c", passwordHash: "hash" });
		expect(result).not.toBeInstanceOf(Error);
		expect(result).toEqual({ id: "generated-id", email: "a@b.c" });

		const stored = adapter.users.get("generated-id");
		expect(stored).toBeDefined();
		expect(stored?.attributes).toEqual({ email: "a@b.c", passwordHash: "hash" });
	});

	test("uses the custom id generator", async () => {
		const adapter = new MockAdapter();
		const createId = () => "custom-id";
		const nyx = createNyx(adapter, createId);

		const result = await nyx.user.create({ email: "a@b.c" });
		expect(result).toEqual({ id: "custom-id", email: "a@b.c" });
	});

	test("ignores a spoofed id in the attributes", async () => {
		const adapter = new MockAdapter();
		const nyx = createNyx(adapter);

		const result = await nyx.user.create({ id: "spoofed", email: "a@b.c" });
		expect(result).toEqual({ id: "generated-id", email: "a@b.c" });
	});

	test("throws the adapter error when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("insertUser");
		const nyx = createNyx(adapter);

		await expect(nyx.user.create({ email: "a@b.c" })).rejects.toThrow("mock failure");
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

	test("throws the adapter error when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("findUserById");
		const nyx = createNyx(adapter);

		await expect(nyx.user.get("user-1")).rejects.toThrow("mock failure");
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

	test("throws the adapter error when the adapter fails", async () => {
		const adapter = new MockAdapter();
		adapter.fail("updateUserById");
		const nyx = createNyx(adapter);

		await expect(nyx.user.updateAttributes("user-1", { email: "new@b.c" })).rejects.toThrow("mock failure");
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

	test("deletes sessions created while the user was being deleted", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: {} });
		const nyx = createNyx(adapter);
		const deleteUserById = adapter.deleteUserById.bind(adapter);
		adapter.deleteUserById = async (userId) => {
			await seedSession(adapter, "late-session", userId);
			await deleteUserById(userId);
		};

		await nyx.user.delete("user-1");
		expect(adapter.users.has("user-1")).toBe(false);
		expect(adapter.sessions.size).toBe(0);
	});

	test("leaves the user untouched when deleting sessions fails", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: {} });
		await seedSession(adapter, "session-1", "user-1");
		adapter.fail("deleteSessionsByUserId");
		const nyx = createNyx(adapter);

		await expect(nyx.user.delete("user-1")).rejects.toThrow("mock failure");
		expect(adapter.users.has("user-1")).toBe(true);
		expect(adapter.sessions.has("session-1")).toBe(true);
	});

	test("throws the adapter error when deleting the user fails", async () => {
		const adapter = new MockAdapter();
		await adapter.insertUser({ id: "user-1", attributes: {} });
		await seedSession(adapter, "session-1", "user-1");
		adapter.fail("deleteUserById");
		const nyx = createNyx(adapter);

		await expect(nyx.user.delete("user-1")).rejects.toThrow("mock failure");
		expect(adapter.users.has("user-1")).toBe(true);
		expect(adapter.sessions.size).toBe(0);
	});
});

describe("adapter errors", () => {
	test("are thrown to the caller unchanged", async () => {
		const adapter = new MockAdapter();
		adapter.fail("findUserById");
		const nyx = createNyx(adapter);

		const error = await nyx.user.get("user-1").then(
			() => undefined,
			(caught: unknown) => caught
		);
		expect(error).toEqual(new Error("mock failure for findUserById"));
	});
});

describe("nyx.user unique violations", () => {
	test("create maps an adapter UNIQUE_VIOLATION to a NyxError and keeps the cause", async () => {
		const adapter = new MockAdapter();
		const cause = new AdapterError("UNIQUE_VIOLATION", "duplicate");
		adapter.insertUser = () => Promise.reject(cause);
		const nyx = createNyx(adapter);

		const error = await nyx.user.create({ email: "a@b.c", passwordHash: "x" }).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(NyxError);
		expect((error as NyxError).code).toBe("UNIQUE_VIOLATION");
		expect((error as NyxError).cause).toBe(cause);
	});

	test("updateAttributes maps an adapter UNIQUE_VIOLATION to a NyxError", async () => {
		const adapter = new MockAdapter();
		adapter.updateUserById = () => Promise.reject(new AdapterError("UNIQUE_VIOLATION", "duplicate"));
		const nyx = createNyx(adapter);

		const error = await nyx.user.updateAttributes("user-1", { email: "a@b.c" }).catch((caught: unknown) => caught);
		expect((error as NyxError).code).toBe("UNIQUE_VIOLATION");
	});

	test("other adapter errors propagate unchanged", async () => {
		const adapter = new MockAdapter();
		const failure = new Error("boom");
		adapter.insertUser = () => Promise.reject(failure);
		const nyx = createNyx(adapter);

		await expect(nyx.user.create({ email: "a@b.c", passwordHash: "x" })).rejects.toBe(failure);
	});
});
