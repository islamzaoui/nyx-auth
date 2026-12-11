import type { Adapter, Attributes, DatabaseUser, UserUniqueKey } from "../adapter";
import type { Nyx } from "../core";
import { AdapterError, NyxError } from "../errors";
import { stripUserReservedAttributes } from "../utils/attributes";
import type { User } from "../utils/types";

/** The type of the value stored under the attribute `K`. */
type UniqueValue<U extends Attributes, K extends UserUniqueKey<U>> = U["select"][K];

/** Maps an adapter's `UNIQUE_VIOLATION` {@link AdapterError} to a {@link NyxError}; rethrows anything else. */
function rethrowUniqueViolation(error: unknown): never {
	if (AdapterError.is(error)) {
		if (error.code === "UNIQUE_VIOLATION") {
			throw new NyxError("UNIQUE_VIOLATION", "A user with one of these unique attributes already exists", {
				cause: error,
				...(error.fields && { fields: error.fields }),
				...(error.constraint && { constraint: error.constraint }),
			});
		}
		if (error.code === "ID_COLLISION") {
			throw new NyxError("ID_COLLISION", "The generated user id is already in use, retry with a new id", { cause: error });
		}
	}
	throw error;
}

/**
 * The user API, accessed through `nyx.user.*` on a {@link Nyx} instance.
 *
 * Handles creating, fetching, updating and deleting users. Methods throw the error from the adapter when an operation fails.
 *
 * @typeParam U - User {@link Attributes} of the adapter (`select` as stored, `insert` as accepted on creation).
 * @typeParam UserAttrs - User attributes exposed to the application.
 */
export class UserAPI<U extends Attributes = Attributes, UserAttrs extends object = U["select"]> {
	private readonly adapter: Adapter<Attributes, U>;
	private readonly createId: () => string;
	private readonly mapUserAttributes: (databaseUserAttributes: U["select"]) => UserAttrs;

	/**
	 * Unmapped access to stored user records. Server-side only: the records
	 * contain every stored attribute, including ones `mapUserAttributes` hides,
	 * such as password hashes. Never return them, or values taken from them, to a client.
	 */
	readonly raw: RawUserAPI<U>;

	constructor(adapter: Adapter<Attributes, U>, createId: () => string, mapUserAttributes: (databaseUserAttributes: U["select"]) => UserAttrs) {
		this.adapter = adapter;
		this.createId = createId;
		this.mapUserAttributes = mapUserAttributes;
		this.raw = new RawUserAPI(adapter);
	}

	/**
	 * The inferred shape of users handled by this instance.
	 *
	 * Use `typeof nyx.user.$infer` to derive the user type:
	 *
	 * ```ts
	 * import { nyx } from "./nyx";
	 *
	 * export type User = typeof nyx.user.$infer;
	 * ```
	 */
	declare readonly $infer: User<UserAttrs>;

	/**
	 * Creates a new user and returns the public user shape.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const user = await nyx.user.create({
	 * 	email,
	 * 	passwordHash,
	 * });
	 * ```
	 *
	 * @param attributes - User attributes to store.
	 * @returns The created user (with `mapUserAttributes` applied).
	 * @throws {NyxError} with code `UNIQUE_VIOLATION` if a unique attribute, such as a username, is already taken.
	 * `fields` and `constraint` say which one, when the database reports it.
	 * @throws {NyxError} with code `ID_COLLISION` if `createId` returned an id that is already in use. Retry.
	 * @throws The adapter's error if the adapter fails to store the user.
	 */
	async create(attributes: U["insert"]): Promise<User<UserAttrs>> {
		const id = this.createId();

		const inserted = await this.adapter
			.insertUser({
				id,
				attributes: stripUserReservedAttributes(attributes),
			})
			.catch(rethrowUniqueViolation);

		return {
			...this.mapUserAttributes(inserted.attributes),
			id: inserted.id,
		};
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
	 * @throws The adapter's error if the adapter fails to fetch the user.
	 */
	async get(id: string): Promise<User<UserAttrs> | null> {
		const user = await this.adapter.findUserById(id);
		if (!user) return null;

		return {
			...this.mapUserAttributes(user.attributes),
			id: user.id,
		};
	}

	/**
	 * Fetches a user by the value of a unique attribute, such as `username`
	 * or `email`, and returns the public user shape.
	 *
	 * The adapter decides which attributes are unique, from the database
	 * schema. Passing a non-unique attribute throws an {@link AdapterError}
	 * with code `INVALID_UNIQUE_KEY`.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const user = await nyx.user.getBy("username", username);
	 * if (!user) {
	 * 	// no user with that username
	 * }
	 * ```
	 *
	 * @param key - The unique attribute to match on.
	 * @param value - The value to match.
	 * @returns The user (with `mapUserAttributes` applied), or `null` if no user matches.
	 * @throws The adapter's error if the adapter fails, or `key` is not a unique attribute.
	 */
	async getBy<K extends UserUniqueKey<U>>(key: K, value: UniqueValue<U, K>): Promise<User<UserAttrs> | null> {
		const user = await this.raw.getBy(key, value);
		if (!user) return null;

		return {
			...this.mapUserAttributes(user.attributes),
			id: user.id,
		};
	}

	/**
	 * Updates the attributes of a user.
	 *
	 * @param id - The id of the user to update.
	 * @param attributes - The attributes to update. The reserved `id` column
	 * is ignored.
	 * @returns `true` if the user was updated, `false` if no user matched or
	 * there was nothing to write.
	 * @throws {NyxError} with code `UNIQUE_VIOLATION` if a unique attribute is already taken.
	 * @throws The adapter's error if the adapter fails to update the user.
	 */
	async updateAttributes(id: string, attributes: Partial<U["select"]>): Promise<boolean> {
		return this.adapter
			.updateUserById(id, {
				attributes: stripUserReservedAttributes(attributes),
			})
			.catch(rethrowUniqueViolation);
	}

	/**
	 * Deletes a user by its id and invalidates all of their sessions.
	 *
	 * Sessions are deleted first; if that fails, the user is left untouched
	 * so the operation can be retried. If it succeeds but deleting the user
	 * fails, the user remains with no active sessions. Sessions are deleted
	 * again after the user, so one created concurrently between the two
	 * statements is not left behind as an orphan.
	 *
	 * @param id - The id of the user to delete.
	 * @returns `true` if the user was deleted, `false` if no user matched.
	 * @throws The adapter's error if the adapter fails to delete the sessions or the user.
	 */
	async delete(id: string): Promise<boolean> {
		await this.adapter.deleteSessionsByUserId(id);
		const deleted = await this.adapter.deleteUserById(id);
		await this.adapter.deleteSessionsByUserId(id);
		return deleted;
	}
}

/**
 * Unmapped, server-side access to stored user records, accessed through
 * `nyx.user.raw.*`.
 *
 * The results contain every stored attribute, including the ones
 * `mapUserAttributes` hides, such as password hashes. Use them to check
 * credentials or in other server-side logic. Never return them, or values
 * taken from them, to a client.
 *
 * @typeParam U - User {@link Attributes} of the adapter.
 */
export class RawUserAPI<U extends Attributes = Attributes> {
	private readonly adapter: Adapter<Attributes, U>;

	constructor(adapter: Adapter<Attributes, U>) {
		this.adapter = adapter;
	}

	/**
	 * Fetches a stored user by its id, without applying `mapUserAttributes`.
	 *
	 * @param id - The id of the user to fetch.
	 * @returns The stored user (`id` and all attributes), or `null` if no user
	 * with that id exists.
	 * @throws The adapter's error if the adapter fails to fetch the user.
	 */
	async get(id: string): Promise<DatabaseUser<U["select"]> | null> {
		return this.adapter.findUserById(id);
	}

	/**
	 * Fetches a stored user by the value of a unique attribute, without applying
	 * `mapUserAttributes`. The adapter rejects attributes that are not unique.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const record = await nyx.user.raw.getBy("username", username);
	 * if (record && (await verifyPassword(password, record.attributes.passwordHash))) {
	 * 	// signed in
	 * }
	 * ```
	 *
	 * @param key - The unique attribute to match on.
	 * @param value - The value to match.
	 * @returns The stored user (`id` and all attributes), or `null` if no user matches.
	 * @throws The adapter's error if the adapter fails, or `key` is not a unique attribute.
	 */
	async getBy<K extends UserUniqueKey<U>>(key: K, value: UniqueValue<U, K>): Promise<DatabaseUser<U["select"]> | null> {
		return this.adapter.findUserByUniqueAttribute(key, value);
	}
}
