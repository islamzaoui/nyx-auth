import type { PasswordHasher } from "@nyx-auth/core/plugins";

// Bun's default is 2 iterations, below the recommended minimum of 3 for Argon2id.
const HASH_OPTIONS = { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 } as const;

/** Argon2id is stronger than the plugin's default hasher, but needs Bun. */
export const argon2idHasher: PasswordHasher = {
	hash: (password) => Bun.password.hash(password, HASH_OPTIONS),
	verify: (password, hash) => Bun.password.verify(password, hash),
};
