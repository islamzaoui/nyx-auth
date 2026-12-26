// 32 characters without l, o, 0 and 1, so each one encodes 5 bits.
const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

function generateRandomString(length: number): string {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);

	let result = "";
	for (const b of bytes) {
		result += ALPHABET[b >> 3];
	}
	return result;
}

/** Generates a session id with 160 bits of entropy. */
export function generateSessionId(): string {
	return generateRandomString(32);
}

/**
 * Generates a session secret with 260 bits of entropy: the shortest that
 * reaches the 256 bits of the SHA-256 hash it is stored as.
 */
export function generateSessionSecret(): string {
	return generateRandomString(52);
}

export async function hashSecret(secret: string): Promise<Uint8Array> {
	const secretBytes = new TextEncoder().encode(secret);
	const secretHashBuffer = await crypto.subtle.digest("SHA-256", secretBytes);
	return new Uint8Array(secretHashBuffer);
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) {
		return false;
	}

	let c = 0;
	const bIterator = b.values();
	for (const aByte of a) {
		const next = bIterator.next();
		if (next.done) {
			return false;
		}
		c |= aByte ^ next.value;
	}

	return c === 0;
}
