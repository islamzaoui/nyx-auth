// Derived at startup so the dummy uses the same argon2id parameters as real
// hashing, keeping the sign-in timing equal for unknown usernames.
const DUMMY_PASSWORD_HASH = await Bun.password.hash(crypto.randomUUID());

export const hashPassword = (password: string) => Bun.password.hash(password);

export function verifyPassword(password: string, hash: string | undefined) {
	return Bun.password.verify(password, hash ?? DUMMY_PASSWORD_HASH);
}
