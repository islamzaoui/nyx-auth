import type { Adapter, Attributes } from "../adapter";
import type { Nyx } from "../core";
import type { NyxError } from "../errors";
import { toNyxError } from "../errors";
import { stripUserReservedAttributes } from "../utils/attributes";
import type { User } from "../utils/types";

/**
 * The user API, accessed through `nyx.user.*` on a {@link Nyx} instance.
 *
 * Handles creating, fetching, updating and deleting users. Public methods
 * throw a {@link NyxError} on failure.
 *
 * @typeParam Select - User attributes as stored in the database.
 * @typeParam Insert - User attributes accepted when creating a user.
 * @typeParam UserAttrs - User attributes exposed to the application.
 */
export class UserAPI<Select extends object = object, Insert extends object = object, UserAttrs extends object = Select> {
	private readonly adapter: Adapter<Attributes, Attributes<Select, Insert>>;
	private readonly createId: () => string;
	private readonly mapUserAttributes: (databaseUserAttributes: Select) => UserAttrs;

	constructor(
		adapter: Adapter<Attributes, Attributes<Select, Insert>>,
		createId: () => string,
		mapUserAttributes: (databaseUserAttributes: Select) => UserAttrs
	) {
		this.adapter = adapter;
		this.createId = createId;
		this.mapUserAttributes = mapUserAttributes;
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
	get $infer(): User<UserAttrs> {
		return {} as User<UserAttrs>;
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
	 * @throws {NyxError} If the operation fails.
	 */
	async create(attributes: Insert): Promise<User<UserAttrs>> {
		try {
			const id = this.createId();

			const insertResult = await this.adapter.insertUser({
				id,
				attributes: stripUserReservedAttributes(attributes),
			});

			return {
				...this.mapUserAttributes(insertResult.attributes),
				id: insertResult.id,
			};
		} catch (cause) {
			throw toNyxError(cause);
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
	async get(id: string): Promise<User<UserAttrs> | null> {
		try {
			const user = await this.adapter.findUserById(id);
			if (!user) return null;

			return {
				...this.mapUserAttributes(user.attributes),
				id: user.id,
			};
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	/**
	 * Updates the attributes of a user.
	 *
	 * @param id - The id of the user to update.
	 * @param attributes - The attributes to update. The reserved `id` column
	 * is ignored.
	 * @throws {NyxError} If the operation fails.
	 */
	async updateAttributes(id: string, attributes: Partial<Select>): Promise<void> {
		try {
			await this.adapter.updateUserbyId(id, {
				attributes: stripUserReservedAttributes(attributes),
			});
		} catch (cause) {
			throw toNyxError(cause);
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
	 * @throws {NyxError} If the operation fails.
	 */
	async delete(id: string): Promise<void> {
		try {
			await this.adapter.deleteSessionsByUserId(id);

			await this.adapter.deleteUserById(id);
		} catch (cause) {
			throw toNyxError(cause);
		}
	}
}
