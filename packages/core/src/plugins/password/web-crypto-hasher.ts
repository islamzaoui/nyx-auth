import { passwordError } from "./error";
import type { PasswordHasher } from "./hasher";

// OWASP recommends 600,000 iterations of PBKDF2-HMAC-SHA256. Deployed
// Cloudflare Workers reject more than 100,000 per call (local ones don't), so they
// are split into rounds, each deriving from the output of the previous one. That
// isn't standard PBKDF2, hence the `nyx-` prefix.
const ITERATIONS = 100_000;
const ROUNDS = 6;
const SALT_BYTES = 16;
const HASH_BYTES = 32;

const FORMAT = /^\$nyx-pbkdf2-sha256\$i=([1-9]\d{0,8}),r=([1-9]\d{0,3})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/**
 * The default {@link PasswordHasher}: PBKDF2-HMAC-SHA256 with 600,000 iterations
 * in total, on the Web Crypto API that every runtime has.
 *
 * Hashes hold their own parameters, so they stay valid if the defaults change.
 */
export const webCryptoHasher: PasswordHasher = {
	async hash(password) {
		const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
		const hash = await derive(password, salt, ITERATIONS, ROUNDS);
		return `$nyx-pbkdf2-sha256$i=${ITERATIONS},r=${ROUNDS}$${encodeBase64(salt)}$${encodeBase64(hash)}`;
	},

	async verify(password, hash) {
		const [, iterations, rounds, salt, expected] = FORMAT.exec(hash) ?? [];
		if (!iterations || !rounds || !salt || !expected) {
			throw passwordError("INVALID_HASH", { message: "The hash was not created by webCryptoHasher" });
		}
		const actual = await derive(password, decodeBase64(salt), Number(iterations), Number(rounds));
		return constantTimeEqual(actual, decodeBase64(expected));
	},
};

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number, rounds: number): Promise<Uint8Array<ArrayBuffer>> {
	let output = new TextEncoder().encode(password);
	for (let round = 0; round < rounds; round++) {
		const key = await crypto.subtle.importKey("raw", output, "PBKDF2", false, ["deriveBits"]);
		output = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, HASH_BYTES * 8));
	}
	return output;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let difference = 0;
	for (const [index, byte] of a.entries()) {
		difference |= byte ^ (b[index] ?? 0);
	}
	return difference === 0;
}

function encodeBase64(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes)).replace(/=+$/, "");
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
