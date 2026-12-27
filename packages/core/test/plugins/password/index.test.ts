import { describe, expect, expectTypeOf, mock, test } from "bun:test";

import { Nyx, NyxError, NyxPluginError } from "../../../src";

import { type PasswordErrorCode, type PasswordHasher, password, webCryptoHasher } from "../../../src/plugins";
import { memoryAdapter, type TestAdapter } from "./memory-adapter";

const session = { mapSessionAttributes: () => ({}) };
const user = { mapUserAttributes: () => ({}) };

/** A fast hasher that counts its calls. */
function fakeHasher() {
	return {
		hash: mock(async (password: string) => `hashed:${password}`),
		verify: mock(async (password: string, hash: string) => hash === `hashed:${password}`),
	};
}

async function setup(hasher: PasswordHasher = fakeHasher()) {
	const logs: string[] = [];
	const log = (message: string) => logs.push(message);
	const nyx = new Nyx({
		adapter: memoryAdapter(),
		logger: { debug: log, warn: log },
		session,
		user,
		plugins: [password({ identifiers: ["email", "username"], hashField: "passwordHash", hasher })],
	});
	const { id } = await nyx.user.create({ email: "a@b.c", username: "ada", passwordHash: "hashed:secret", age: 1 });
	const { id: noPasswordId } = await nyx.user.create({ email: "no@b.c", username: null, passwordHash: null, age: 1 });
	return { nyx, id, noPasswordId, logs };
}

async function expectPluginError(promise: Promise<unknown>, code: PasswordErrorCode): Promise<NyxPluginError> {
	const error = await promise.then(
		() => undefined,
		(error: unknown) => error
	);
	if (!NyxError.is("PLUGIN_ERROR", error) || !(error.cause instanceof NyxPluginError)) throw new Error("Expected a plugin error", { cause: error });
	expect(error.cause).toMatchObject({ plugin: "password", code });
	return error.cause;
}

describe("nyx.auth.password.verify", () => {
	test("returns only the user id, for every identifier", async () => {
		const { nyx, id, logs } = await setup();

		expect(await nyx.auth.password.verify("email", "a@b.c", "secret")).toEqual({ userId: id });
		expect(await nyx.auth.password.verify("username", "ada", "secret")).toEqual({ userId: id });
		expect(logs).toEqual([]);
	});

	test.each([
		["a wrong password", "a@b.c", "wrong"],
		["an unknown user", "unknown@b.c", "secret"],
		["a user without a password", "no@b.c", "secret"],
		["another user's identifier", "ada", "secret"],
	])("returns null for %s", async (_name, email, input) => {
		const { nyx } = await setup();

		expect(await nyx.auth.password.verify("email", email, input)).toBeNull();
	});

	test.each([
		["a valid password", "a@b.c", "secret"],
		["a wrong password", "a@b.c", "wrong"],
		["an unknown user", "unknown@b.c", "secret"],
		["a user without a password", "no@b.c", "secret"],
	])("does the same work for %s, from the first call", async (_name, email, input) => {
		const hasher = fakeHasher();
		const { nyx } = await setup(hasher);

		await nyx.auth.password.verify("email", email, input);
		expect([hasher.hash.mock.calls.length, hasher.verify.mock.calls.length]).toEqual([1, 1]);
		await nyx.auth.password.verify("email", email, input);
		expect([hasher.hash.mock.calls.length, hasher.verify.mock.calls.length]).toEqual([1, 2]);
	});

	test("never accepts a match with the dummy hash", async () => {
		const { nyx } = await setup({ hash: async () => "hash", verify: async () => true });

		expect(await nyx.auth.password.verify("email", "unknown@b.c", "secret")).toBeNull();
		expect(await nyx.auth.password.verify("email", "no@b.c", "secret")).toBeNull();
	});

	test("logs why a password was rejected, without the input or the hash", async () => {
		const { nyx, id, noPasswordId, logs } = await setup();
		await nyx.auth.password.verify("email", "a@b.c", "wrong");
		await nyx.auth.password.verify("email", "no@b.c", "wrong");
		await nyx.auth.password.verify("email", "unknown@b.c", "wrong");

		expect(logs).toEqual([
			`Nyx: password rejected: wrong password (user ${id})`,
			`Nyx: password rejected: no password set (user ${noPasswordId})`,
			"Nyx: password rejected: user not found",
		]);
	});

	test("rejects an identifier that is not configured", async () => {
		const { nyx } = await setup();
		// @ts-expect-error -- not an identifier
		const error = await expectPluginError(nyx.auth.password.verify("passwordHash", "hashed:secret", "secret"), "UNKNOWN_IDENTIFIER");

		expect(error.message).toBe('"passwordHash" is not one of the identifiers of the password plugin');
	});

	test("throws the error of the lookup as is", async () => {
		const nyx = new Nyx({
			adapter: memoryAdapter(),
			session,
			user,
			plugins: [password({ identifiers: ["passwordHash"], hashField: "passwordHash", hasher: fakeHasher() })],
		});
		const error = await nyx.auth.password.verify("passwordHash", "a", "b").catch((error: unknown) => error);

		expect(NyxError.is("FIELD_NOT_UNIQUE", error)).toBe(true);
	});

	test("throws when the hasher fails to verify", async () => {
		const cause = new Error("unsupported hash");
		const { nyx } = await setup({ ...fakeHasher(), verify: () => Promise.reject(cause) });

		expect((await expectPluginError(nyx.auth.password.verify("email", "a@b.c", "secret"), "HASHER_FAILED")).cause).toBe(cause);
	});

	test("throws when the stored hash was created by another hasher", async () => {
		const { nyx } = await setup(webCryptoHasher);

		await expectPluginError(nyx.auth.password.verify("email", "a@b.c", "secret"), "INVALID_HASH");
	});

	test("recovers when the dummy hash could not be created", async () => {
		const hasher = fakeHasher();
		hasher.hash.mockRejectedValueOnce(new Error("temporary"));
		const { nyx, id } = await setup(hasher);

		await expectPluginError(nyx.auth.password.verify("email", "a@b.c", "secret"), "HASHER_FAILED");
		expect(await nyx.auth.password.verify("email", "a@b.c", "secret")).toEqual({ userId: id });
	});
});

describe("nyx.auth.password.hash", () => {
	test("throws when the hasher fails, even synchronously", async () => {
		const { nyx } = await setup({
			...fakeHasher(),
			hash: () => {
				throw new Error("failed");
			},
		});

		await expectPluginError(nyx.auth.password.hash("secret"), "HASHER_FAILED");
	});

	test.each([
		["the default hasher", undefined],
		["Bun.password", Bun.password],
	])("creates hashes that verify accepts, with %s", async (_name, hasher) => {
		const nyx = new Nyx({
			adapter: memoryAdapter(),
			session,
			user,
			plugins: [password({ identifiers: ["email"], hashField: "passwordHash", hasher })],
		});
		const passwordHash = await nyx.auth.password.hash("secret");
		const { id } = await nyx.user.create({ email: "a@b.c", username: null, passwordHash, age: 1 });

		expect(passwordHash).not.toContain("secret");
		expect(await nyx.auth.password.verify("email", "a@b.c", "secret")).toEqual({ userId: id });
		expect(await nyx.auth.password.verify("email", "a@b.c", "wrong")).toBeNull();
	});
});

// These are checked by `bun check`: the functions are never called.
describe("types", () => {
	test("infers the identifiers and results", () => {
		(adapter: TestAdapter) => {
			const nyx = new Nyx({ adapter, session, user, plugins: [password({ identifiers: ["email", "username"], hashField: "passwordHash" })] });

			expectTypeOf(nyx.auth.password.verify).parameters.toEqualTypeOf<["email" | "username", string, string]>();
			expectTypeOf(nyx.auth.password.verify).returns.resolves.toEqualTypeOf<{ userId: string } | null>();
			expectTypeOf(nyx.auth.password.hash).returns.resolves.toEqualTypeOf<string>();
		};
	});

	test("rejects invalid options", () => {
		(adapter: TestAdapter) => {
			// @ts-expect-error -- not a column
			new Nyx({ adapter, session, user, plugins: [password({ identifiers: ["phone"], hashField: "passwordHash" })] });
			// @ts-expect-error -- one of them is not a column
			new Nyx({ adapter, session, user, plugins: [password({ identifiers: ["email", "phone"], hashField: "passwordHash" })] });
			// @ts-expect-error -- not a string column
			new Nyx({ adapter, session, user, plugins: [password({ identifiers: ["age"], hashField: "passwordHash" })] });
			// @ts-expect-error -- not a column
			new Nyx({ adapter, session, user, plugins: [password({ identifiers: ["email"], hashField: "hash" })] });
			// @ts-expect-error -- at least one identifier is required
			password({ identifiers: [], hashField: "passwordHash" });
		};
	});
});
