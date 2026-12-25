import type { DatabaseSession, DatabaseUser } from "@nyx-auth/core";

import { isSecretHash } from "./sanitize";

/** A selected user row: the base column plus any attribute columns. */
export type UserRow = Omit<DatabaseUser, "attributes"> & Record<string, unknown>;

/** A selected session row: the base columns plus any attribute columns. */
export type SessionRow = Omit<DatabaseSession, "attributes"> & Record<string, unknown>;

/** Whether a joined row is a session with a usable, binary secret hash. */
export function isSessionRow(row: SessionRow | UserRow): row is SessionRow {
	return isSecretHash(row.secretHash);
}

export function mapRowToSession<A extends object>(row: SessionRow): DatabaseSession<A> {
	const { id, userId, secretHash, createdAt, lastVerifiedAt, ...attributes } = row;
	return {
		id,
		userId,
		secretHash,
		createdAt,
		lastVerifiedAt,
		attributes: attributes as A,
	};
}

export function mapRowToUser<A extends object>(row: UserRow): DatabaseUser<A> {
	const { id, ...attributes } = row;
	return {
		id,
		attributes: attributes as A,
	};
}
