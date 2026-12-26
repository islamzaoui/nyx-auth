// Bun's default is 2 iterations, below the recommended minimum of 3 for Argon2id.
const HASH_OPTIONS = { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 } as const;

export function hashPassword(password: string): Promise<string> {
	return Bun.password.hash(password, HASH_OPTIONS);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
	return Bun.password.verify(password, hash);
}
