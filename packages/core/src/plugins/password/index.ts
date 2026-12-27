import { NyxError } from "../../errors";
import type { NyxPlugin } from "../../plugin";
import { passwordError } from "./error";
import type { PasswordHasher } from "./hasher";
import { webCryptoHasher } from "./web-crypto-hasher";

/** Options of the {@link password} plugin. */
export interface PasswordOptions<Identifier extends string, HashField extends string> {
	/** The columns of the users table that users can sign in with. Each must be unique. */
	identifiers: readonly [Identifier, ...Identifier[]];
	/** The column of the users table that holds the password hash, `null` for users without a password. */
	hashField: HashField;
	/**
	 * Hashes and verifies the passwords, e.g. with Argon2id.
	 *
	 * @defaultValue `webCryptoHasher`, which works in every runtime
	 */
	hasher?: PasswordHasher;
}

/** The API of the {@link password} plugin, accessed through `nyx.auth.password.*`. */
export interface PasswordAPI<Identifier extends string> {
	/**
	 * Verifies the password of a user.
	 *
	 * An unknown user, a user without a password and a wrong password all return
	 * `null` after hashing the password once, so that neither the result nor the
	 * response time tells them apart.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const verified = await nyx.auth.password.verify("email", email, password);
	 * if (!verified) {
	 * 	return; // invalid credentials
	 * }
	 * const { token } = await nyx.session.create(verified.userId, attributes);
	 * ```
	 *
	 * @param identifier - Which of the `identifiers` to look the user up by.
	 * @param value - The value of the identifier.
	 * @param password - The password to verify.
	 * @returns The id of the user, or `null` if the credentials are invalid.
	 * @throws {NyxError} If the lookup fails, with the code `FIELD_NOT_UNIQUE` if
	 * the identifier is not a unique column, or `PLUGIN_ERROR` if the hasher fails.
	 */
	verify(identifier: Identifier, value: string, password: string): Promise<{ userId: string } | null>;

	/**
	 * Hashes a password, to store in the `hashField` column.
	 *
	 * ### Example
	 *
	 * ```ts
	 * await nyx.user.create({ email, passwordHash: await nyx.auth.password.hash(password) });
	 * ```
	 *
	 * @throws {NyxError} With the code `PLUGIN_ERROR` if the hasher fails.
	 */
	hash(password: string): Promise<string>;
}

/** The type of the {@link password} plugin, which requires its columns to hold strings. */
export type PasswordPlugin<Identifier extends string, HashField extends string> = NyxPlugin<
	"password",
	PasswordAPI<Identifier>,
	{ user: Record<Identifier | HashField, string | null> }
>;

/**
 * Lets users sign in with a password and an identifier, such as their email or
 * username.
 *
 * ### Example
 *
 * ```ts
 * const nyx = new Nyx({
 * 	// ...
 * 	plugins: [password({ identifiers: ["email", "username"], hashField: "passwordHash" })],
 * });
 * ```
 *
 * @param options - See {@link PasswordOptions}.
 */
export function password<const Identifier extends string, const HashField extends string>({
	identifiers,
	hashField,
	hasher = webCryptoHasher,
}: PasswordOptions<Identifier, HashField>): PasswordPlugin<Identifier, HashField> {
	let dummyHash: Promise<string> | undefined;

	/** A hash to verify against when there is none, created once as it is slow. */
	function getDummyHash(): Promise<string> {
		dummyHash ??= runHasher(() => hasher.hash(crypto.randomUUID())).catch((error) => {
			dummyHash = undefined; // retry on the next call
			throw error;
		});
		return dummyHash;
	}

	return {
		id: "password",
		init({ user: { raw }, logger }) {
			return {
				async verify(identifier, value, password) {
					if (!identifiers.includes(identifier)) {
						throw passwordError("UNKNOWN_IDENTIFIER", { message: `"${identifier}" is not one of the identifiers of the password plugin` });
					}

					// Always awaited, or the first unknown user would take longer than a known one
					const dummy = await getDummyHash();
					const user = await raw.findUnique(identifier, value);
					const hash = user?.[hashField] || null;
					const matches = await runHasher(() => hasher.verify(password, hash ?? dummy));

					if (user && hash && matches) return { userId: user.id };

					const reason = user ? `${hash ? "wrong password" : "no password set"} (user ${user.id})` : "user not found";
					logger.debug(`Nyx: password rejected: ${reason}`);
					return null;
				},

				hash: (password) => runHasher(() => hasher.hash(password)),
			};
		},
	};
}

async function runHasher<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (cause) {
		if (cause instanceof NyxError) throw cause;
		throw passwordError("HASHER_FAILED", { cause });
	}
}
