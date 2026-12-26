import type { DatabaseSession, DatabaseSessionWithUser, DatabaseUser } from "@nyx-auth/core";

/** The base columns every session table must have. */
export type SessionColumns = Omit<DatabaseSession, "attributes">;

/** The base columns every user table must have. */
export type UserColumns = Omit<DatabaseUser, "attributes">;

// The drivers only know about the base columns, so the attribute columns are
// untyped here. The factories in `adapter.ts` type them from the tables.

export function mapRowToSession<A extends object>(row: SessionColumns): DatabaseSession<A> {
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

export function mapRowToUser<A extends object>(row: UserColumns): DatabaseUser<A> {
	const { id, ...attributes } = row;
	return {
		id,
		attributes: attributes as A,
	};
}

export function mapJoinedRow<A extends object, UA extends object>(row: {
	session: SessionColumns;
	user: UserColumns;
}): DatabaseSessionWithUser<A, UA> | null {
	// Fail closed: a misconfigured (non-binary) secretHash column can never
	// match a real secret, so treat the session as invalid. This keeps
	// "existing session with bad hash" indistinguishable from "session not
	// found", which an error path would otherwise expose.
	if (!isSecretHash(row.session.secretHash)) return null;

	return { session: mapRowToSession<A>(row.session), user: mapRowToUser<UA>(row.user) };
}

/**
 * Returns true when the session secret hash was stored as a binary column.
 *
 * nyx-auth compares hashes byte-wise, so a `secretHash` stored as TEXT (e.g.
 * base64 or hex) can never match. Reading such a row fails closed — the
 * session is treated as invalid, so an unauthenticated caller cannot
 * distinguish an existing session with a misconfigured hash column from a
 * missing session.
 */
export function isSecretHash(secretHash: unknown): secretHash is Uint8Array {
	return secretHash instanceof Uint8Array;
}
