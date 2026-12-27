import { describe, expect, test } from "bun:test";
import { pbkdf2Sync } from "node:crypto";

import { webCryptoHasher } from "../../../src/plugins";

describe("webCryptoHasher", () => {
	test("verifies the password it hashed only", async () => {
		const hash = await webCryptoHasher.hash("Pässw0rd 🔑");

		expect(hash).toMatch(/^\$nyx-pbkdf2-sha256\$i=100000,r=6\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
		expect(await webCryptoHasher.verify("Pässw0rd 🔑", hash)).toBe(true);
		expect(await webCryptoHasher.verify("Pässw0rd", hash)).toBe(false);
		expect(await webCryptoHasher.verify("", hash)).toBe(false);
	});

	test("salts every hash", async () => {
		expect(await webCryptoHasher.hash("password")).not.toBe(await webCryptoHasher.hash("password"));
	});

	test("chains rounds of PBKDF2, with the parameters in the hash", async () => {
		const salt = Buffer.from("0123456789abcdef");
		const base64 = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");
		const round = (input: string | Buffer) => pbkdf2Sync(input, salt, 1000, 32, "sha256");
		const hash = (rounds: number, output: Buffer) => `$nyx-pbkdf2-sha256$i=1000,r=${rounds}$${base64(salt)}$${base64(output)}`;

		expect(await webCryptoHasher.verify("password", hash(1, round("password")))).toBe(true);
		expect(await webCryptoHasher.verify("password", hash(3, round(round(round("password")))))).toBe(true);
		expect(await webCryptoHasher.verify("password", hash(2, round(round(round("password")))))).toBe(false);
	});

	test.each([[""], ["password"], ["$argon2id$v=19$m=65536,t=3,p=1$c2FsdA$aGFzaA"], ["$nyx-pbkdf2-sha256$i=0,r=6$c2FsdA$aGFzaA"]])(
		"rejects a hash it did not create: %p",
		async (hash) => {
			await expect(webCryptoHasher.verify("password", hash)).rejects.toMatchObject({
				name: "NyxError",
				code: "PLUGIN_ERROR",
				cause: { name: "NyxPluginError", plugin: "password", code: "INVALID_HASH" },
			});
		}
	);
});
