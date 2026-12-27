import type { Attributes } from "../adapter/models";
import type { Store } from "../adapter/store";
import type { NyxError } from "../errors";
import { toNyxError } from "../errors";
import type { NyxUser, UserField, UserFieldValue } from "../types";
import type { UserNormalizer } from "./normalize";
import { toNyxUser } from "./to-nyx-user";

/**
 * The raw user API, accessed through `nyx.user.raw.*`.
 *
 * Returns users with every stored attribute, without applying
 * `mapUserAttributes`. Use it on the server when you need a sensitive
 * attribute, e.g. to verify a password hash, and never send its results to a
 * client. Methods throw a {@link NyxError} on failure.
 *
 * @typeParam UA - User {@link Attributes} of the adapter.
 */
export class RawUserAPI<UA extends Attributes> {
	private readonly store: Store;
	private readonly normalizer: UserNormalizer;

	constructor(store: Store, normalizer: UserNormalizer) {
		this.store = store;
		this.normalizer = normalizer;
	}

	/**
	 * Fetches a user by its id, with every stored attribute.
	 *
	 * @param id - The id of the user to fetch.
	 * @returns The unmapped user, or `null` if no user with that id exists.
	 * @throws {NyxError} If the operation fails.
	 */
	async get(id: string): Promise<NyxUser<UA["select"]> | null> {
		try {
			const user = await this.store.users.findUnique({ where: { id } });
			return user && toNyxUser(user, (attributes: UA["select"]) => attributes);
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	/**
	 * Fetches a user by a unique field, with every stored attribute.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const user = await nyx.user.raw.findUnique("email", email);
	 * if (user && (await verify(user.passwordHash, password))) {
	 * 	await nyx.session.create(user.id, {});
	 * }
	 * ```
	 *
	 * @param field - The name of a unique field.
	 * @param value - The value to look for, compared as is after applying
	 * `user.normalize`.
	 * @returns The unmapped user, or `null` if no user has that value.
	 * @throws {NyxError} If the operation fails, with the code
	 * `FIELD_NOT_UNIQUE` if the field is not unique.
	 */
	async findUnique<Field extends UserField<UA["select"]>>(
		field: Field,
		value: UserFieldValue<UA["select"], Field>
	): Promise<NyxUser<UA["select"]> | null> {
		try {
			const user = await this.store.users.findUnique({ where: { [field]: this.normalizer.value(field, value) } });
			return user && toNyxUser(user, (attributes: UA["select"]) => attributes);
		} catch (cause) {
			throw toNyxError(cause, { FIELD_NOT_UNIQUE: "FIELD_NOT_UNIQUE" });
		}
	}
}
