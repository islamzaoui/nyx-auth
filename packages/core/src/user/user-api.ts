import type { Adapter } from "../adapter/adapter";
import type { Attributes } from "../adapter/models";
import type { NyxError } from "../errors";
import { toNyxError } from "../errors";
import type { Nyx } from "../nyx";
import type { MappedUserAttributes, NyxUser, UserField, UserFieldValue } from "../types";
import { stripUserReservedAttributes } from "../utils/attributes";
import { RawUserAPI } from "./raw-user-api";
import { toNyxUser } from "./to-nyx-user";

/**
 * The user API, accessed through `nyx.user.*` on a {@link Nyx} instance.
 *
 * Handles creating, fetching, updating and deleting users. Public methods
 * throw a {@link NyxError} on failure.
 *
 * @typeParam UA - User {@link Attributes} of the adapter.
 * @typeParam UserAttrs - User attributes exposed to the application.
 */
export class UserAPI<UA extends Attributes, UserAttrs extends MappedUserAttributes> {
	/**
	 * Fetches users with every stored attribute, including the sensitive ones
	 * that `mapUserAttributes` leaves out. Never send its results to a client.
	 */
	readonly raw: RawUserAPI<UA>;

	private readonly adapter: Adapter<Attributes, UA>;
	private readonly createId: () => string;
	private readonly mapUserAttributes: (attributes: UA["select"]) => UserAttrs;

	constructor(adapter: Adapter<Attributes, UA>, createId: () => string, mapUserAttributes: (attributes: UA["select"]) => UserAttrs) {
		this.raw = new RawUserAPI(adapter);
		this.adapter = adapter;
		this.createId = createId;
		this.mapUserAttributes = mapUserAttributes;
	}

	/**
	 * Creates a new user and returns the public user shape.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const result = await nyx.user.create({
	 * 	email,
	 * 	passwordHash,
	 * 	createdAt: new Date().toISOString(),
	 * });
	 * ```
	 *
	 * @param attributes - User attributes to store.
	 * @returns The created user (with `mapUserAttributes` applied).
	 * @throws {NyxError} If the operation fails, with the code
	 * `USER_ALREADY_EXISTS` if a unique attribute is taken.
	 */
	async create(attributes: UA["insert"]): Promise<NyxUser<UserAttrs>> {
		try {
			const id = this.createId();

			const insertResult = await this.adapter.insertUser({
				id,
				attributes: stripUserReservedAttributes(attributes),
			});

			return toNyxUser(insertResult, this.mapUserAttributes);
		} catch (cause) {
			throw toNyxError(cause, { UNIQUE_VIOLATION: "USER_ALREADY_EXISTS" });
		}
	}

	/**
	 * Fetches a user by its id and returns the public user shape.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const user = await nyx.user.get(userId);
	 * if (!user) {
	 * 	// user does not exist
	 * }
	 * ```
	 *
	 * @param id - The id of the user to fetch.
	 * @returns The user (with `mapUserAttributes` applied), or `null` if no user
	 * with that id exists.
	 * @throws {NyxError} If the operation fails.
	 */
	async get(id: string): Promise<NyxUser<UserAttrs> | null> {
		try {
			const user = await this.adapter.findUserById(id);
			if (!user) return null;

			return toNyxUser(user, this.mapUserAttributes);
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	/**
	 * Fetches a user by a unique field and returns the public user shape.
	 *
	 * Every stored field is accepted by the types, since they can't tell which
	 * ones are unique. The adapter rejects the others when called.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const user = await nyx.user.findUnique("email", email);
	 * ```
	 *
	 * @param field - The name of a unique field.
	 * @param value - The value to look for, compared as is.
	 * @returns The user (with `mapUserAttributes` applied), or `null` if no user
	 * has that value.
	 * @throws {NyxError} If the operation fails, with the code
	 * `FIELD_NOT_UNIQUE` if the field is not unique.
	 */
	async findUnique<Field extends UserField<UA["select"]>>(
		field: Field,
		value: UserFieldValue<UA["select"], Field>
	): Promise<NyxUser<UserAttrs> | null> {
		try {
			const user = await this.adapter.findUserByUnique(field, value);
			if (!user) return null;

			return toNyxUser(user, this.mapUserAttributes);
		} catch (cause) {
			throw toNyxError(cause, { FIELD_NOT_UNIQUE: "FIELD_NOT_UNIQUE" });
		}
	}

	/**
	 * Updates the attributes of a user.
	 *
	 * @param id - The id of the user to update.
	 * @param attributes - The attributes to update. The reserved `id` column
	 * is ignored.
	 * @throws {NyxError} If the operation fails, with the code
	 * `USER_ALREADY_EXISTS` if a unique attribute is taken.
	 */
	async updateAttributes(id: string, attributes: Partial<UA["insert"]>): Promise<void> {
		try {
			await this.adapter.updateUserbyId(id, {
				attributes: stripUserReservedAttributes(attributes),
			});
		} catch (cause) {
			throw toNyxError(cause, { UNIQUE_VIOLATION: "USER_ALREADY_EXISTS" });
		}
	}

	/**
	 * Deletes a user by its id and invalidates all of their sessions.
	 *
	 * Sessions are deleted first; if that fails, the user is left untouched
	 * so the operation can be retried. If it succeeds but deleting the user
	 * fails, the user remains with no active sessions.
	 *
	 * @param id - The id of the user to delete.
	 * @throws {NyxError} If the operation fails, with the code
	 * `USER_IN_USE` if other records still depend on the user.
	 */
	async delete(id: string): Promise<void> {
		try {
			await this.adapter.deleteSessionsByUserId(id);

			await this.adapter.deleteUserById(id);
		} catch (cause) {
			throw toNyxError(cause, { FOREIGN_KEY_VIOLATION: "USER_IN_USE" });
		}
	}
}
