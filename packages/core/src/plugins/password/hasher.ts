/**
 * Hashes and verifies passwords. `Bun.password` is one.
 *
 * Both parameters of `verify` are strings, so types can't tell if they are
 * swapped: some libraries take the hash first and need to be wrapped.
 */
export interface PasswordHasher {
	/** Returns a salted hash of the password, along with everything needed to verify it. */
	hash(password: string): Promise<string>;
	/** Returns whether the password matches the hash. */
	verify(password: string, hash: string): Promise<boolean>;
}
