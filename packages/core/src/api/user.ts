import type { Adapter, Attributes } from "../adapter";
import type { Nyx } from "../core";
import type { NyxError } from "../errors";
import { toNyxError } from "../errors";
import type { MappedUserAttributes, NyxUser } from "../types";
import { toNyxUser } from "../types";
import { stripUserReservedAttributes } from "../utils/attributes";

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
	private readonly adapter: Adapter<Attributes, UA>;
	private readonly createId: () => string;
	private readonly mapUserAttributes: (attributes: UA["select"]) => UserAttrs;

	constructor(adapter: Adapter<Attributes, UA>, createId: () => string, mapUserAttributes: (attributes: UA["select"]) => UserAttrs) {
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
	 * @throws {NyxError} If the operation fails.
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
	 * Updates the attributes of a user.
	 *
	 * @param id - The id of the user to update.
	 * @param attributes - The attributes to update. The reserved `id` column
	 * is ignored.
	 * @throws {NyxError} If the operation fails.
	 */
	async updateAttributes(id: string, attributes: Partial<UA["insert"]>): Promise<void> {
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
