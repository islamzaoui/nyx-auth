import type { Adapter, Attributes, DatabaseSession } from "../adapter";
import type { Nyx, NyxOptions } from "../core";
import type { TimeSpan } from "../time-span";
import { stripSessionReservedAttributes } from "../utils/attributes";
import { constantTimeEqual, generateSessionId, hashSecret } from "../utils/crypto";
import type { Session, User } from "../utils/types";
import type { UserAPI } from "./user";

const SESSION_TOKEN_PATTERN = /^[a-kmnp-z2-9]{20,64}\.[a-kmnp-z2-9]{20,64}$/;

// Fixed hash used to equalize the timing of `validateToken` between the
// "session not found" and "wrong secret" paths (see `compareWithDummySecret`).
// Any fixed 32-byte value would do — it never matches a real secret, it only
// exists so `constantTimeEqual` runs its full byte loop at the same cost as
// the real comparison.
const DUMMY_SECRET_HASH = new Uint8Array(32);

/**
 * The session API, accessed through `nyx.session.*` on a {@link Nyx} instance.
 *
 * Handles creating, validating, invalidating and updating sessions. Methods
 * throw when an operation fails.
 *
 * @typeParam S - Session {@link Attributes} of the adapter (`select` as stored, `insert` as accepted on creation).
 * @typeParam U - User {@link Attributes} of the adapter.
 * @typeParam SessionAttrs - Session attributes exposed to the application.
 * @typeParam UserAttrs - User attributes exposed to the application.
 */
export class SessionAPI<
	S extends Attributes = Attributes,
	U extends Attributes = Attributes,
	SessionAttrs extends object = S["select"],
	UserAttrs extends object = U["select"],
> {
	private readonly adapter: Adapter<S, U>;
	private readonly inactivityTimeout: TimeSpan;
	private readonly activityCheckInterval: TimeSpan;
	private readonly mapSessionAttributes: (databaseSessionAttributes: S["select"]) => SessionAttrs;
	private readonly mapUserAttributes: (databaseUserAttributes: U["select"]) => UserAttrs;

	/**
	 * Unmapped access to stored session records. Server-side only: the records
	 * contain the secret hash and every stored attribute, so never return them,
	 * or values taken from them, to a client.
	 */
	readonly raw: RawSessionAPI<S, U>;

	constructor(
		adapter: Adapter<S, U>,
		inactivityTimeout: TimeSpan,
		activityCheckInterval: TimeSpan,
		mapSessionAttributes: (databaseSessionAttributes: S["select"]) => SessionAttrs,
		mapUserAttributes: (databaseUserAttributes: U["select"]) => UserAttrs
	) {
		this.adapter = adapter;
		this.inactivityTimeout = inactivityTimeout;
		this.activityCheckInterval = activityCheckInterval;
		this.mapSessionAttributes = mapSessionAttributes;
		this.mapUserAttributes = mapUserAttributes;
		this.raw = new RawSessionAPI(adapter);
	}

	/**
	 * The inferred shape of sessions handled by this instance.
	 *
	 * Use `typeof nyx.session.$infer` to derive the session type:
	 *
	 * ```ts
	 * import { nyx } from "./nyx";
	 *
	 * export type Session = typeof nyx.session.$infer;
	 * ```
	 */
	get $infer(): Session<SessionAttrs> {
		return {} as Session<SessionAttrs>;
	}

	/**
	 * Creates a new session for a user and returns the session token and value.
	 *
	 * The token is the credential to give to the client (e.g. via a cookie) —
	 * it contains the session secret and can only be seen once. The session
	 * value is the public shape exposed to the application.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const { token } = await nyx.session.create(userId, { ipAddress: "127.0.0.1" });
	 * setCookie(c, "session", token, {
	 * 	httpOnly: true,
	 * 	secure: true,
	 * 	sameSite: "Lax",
	 * 	path: "/",
	 * });
	 * ```
	 *
	 * @param userId - The id of the user the session belongs to.
	 * @param attributes - Session attributes to store.
	 * @returns The session token and value.
	 * @throws The adapter's error if the adapter fails to store the session.
	 */
	async create(userId: string, attributes: S["insert"]): Promise<{ token: string; value: Session<SessionAttrs> }> {
		const now = new Date();

		const id = generateSessionId();
		const secret = generateSessionId();
		const secretHash = await hashSecret(secret);

		const token = `${id}.${secret}`;

		const inserted = await this.adapter.insertSession({
			id,
			userId,
			secretHash,
			createdAt: now,
			lastVerifiedAt: now,
			attributes: stripSessionReservedAttributes(attributes),
		});

		return {
			token,
			value: this.toPublicSession(inserted),
		};
	}

	/**
	 * Validates a session token and returns the session and its user.
	 *
	 * - Returns `null` when the token is malformed, the session does not
	 *   exist, the secret is wrong, or the session has expired.
	 * - Deletes expired sessions and refreshes `lastVerifiedAt` when the
	 *   {@link NyxOptions.session.activityCheckInterval} has elapsed. Both
	 *   are best-effort writes: failures never change the validation result.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const result = await nyx.session.validateToken(token);
	 * if (!result) {
	 * 	// not authenticated
	 * }
	 * const { session, user } = result;
	 * ```
	 *
	 * @param token - The session token, e.g. read from a cookie.
	 * @returns The validated session and its user, or `null` if invalid.
	 * @throws The adapter's error if the adapter fails to look up the session.
	 */
	async validateToken(token: string): Promise<{ session: Session<SessionAttrs>; user: User<UserAttrs> } | null> {
		if (!SESSION_TOKEN_PATTERN.test(token)) return null;

		const tokenParts = token.split(".");
		const sessionId = tokenParts[0];
		const sessionSecret = tokenParts[1];
		if (!sessionId || !sessionSecret) return null;

		const combined = await this.adapter.findSessionWithUserById(sessionId);
		// Read the clock after the lookup so a slow query cannot backdate
		// the expiry check or the refreshed `lastVerifiedAt`.
		const now = new Date();
		if (!combined) {
			// Timing equalization: the real path below hashes the supplied
			// secret and constant-time compares it against the stored hash.
			// Returning early here would make the "session id not found" case
			// measurably faster than the "wrong secret" case, letting an
			// attacker probe which session ids exist via response timing.
			// This equalizes the post-query crypto; the database lookup itself
			// (joined row + mapping vs a miss) still differs slightly, so the
			// oracle is narrowed rather than eliminated.
			await this.compareWithDummySecret(sessionSecret);
			return null;
		}

		const { session: dbSession, user: dbUser } = combined;

		// The session ID is not a credential — the secret is the proof. Verify
		// it before any state mutation (expiry deletion) so the session can
		// only be acted upon by its holder. This also keeps the hashing work
		// uniform across all "session found" paths, matching the dummy-hash
		// path above.
		const tokenSecretHash = await hashSecret(sessionSecret);
		const validSecret = constantTimeEqual(tokenSecretHash, dbSession.secretHash);
		if (!validSecret) {
			return null;
		}

		const activeSession = await this.checkSessionExpiry(dbSession, now);
		if (!activeSession) {
			return null;
		}

		let lastVerifiedAt = dbSession.lastVerifiedAt;
		if (this.activityCheckInterval.elapsedSince(dbSession.lastVerifiedAt, now)) {
			// The refresh is a best-effort write: whether the adapter throws,
			// the session stays valid and keeps its previous lastVerifiedAt.
			const refreshed = await this.adapter.updateSessionById(dbSession.userId, dbSession.id, { lastVerifiedAt: now }).catch(() => false);
			if (refreshed) {
				lastVerifiedAt = now;
			}
		}

		return {
			session: this.toPublicSession(dbSession, lastVerifiedAt),
			user: {
				...this.mapUserAttributes(dbUser.attributes),
				id: dbUser.id,
			},
		};
	}

	/**
	 * Deletes a session of a user by its id.
	 *
	 * Only the user's own sessions can be deleted. A session that belongs to
	 * another user is left alone and `false` is returned, the same as for a
	 * session that does not exist.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const result = await nyx.session.validateToken(token);
	 * if (result) {
	 * 	await nyx.session.invalidate(result.user.id, result.session.id);
	 * }
	 * ```
	 *
	 * @param userId - The id of the user the session must belong to.
	 * @param sessionId - The id of the session to delete.
	 * @returns `true` if the session was deleted, `false` if no session of that user matched.
	 * @throws The adapter's error if the adapter fails to delete the session.
	 */
	async invalidate(userId: string, sessionId: string): Promise<boolean> {
		return this.adapter.deleteSessionById(userId, sessionId);
	}

	/**
	 * Deletes all expired sessions.
	 *
	 * A session is expired when it has exceeded the inactivity timeout — the
	 * same check used during validation. Expired sessions are normally only
	 * deleted lazily when their token is re-presented, so call this regularly
	 * (e.g. on a cron job) to stop stale rows from accumulating.
	 *
	 * @returns The number of sessions deleted.
	 * @throws The adapter's error if the adapter fails to delete the sessions.
	 */
	async invalidateExpiredSessions(): Promise<number> {
		const olderThan = new Date(Date.now() - this.inactivityTimeout.milliseconds());
		return this.adapter.deleteExpiredSessions(olderThan);
	}

	/**
	 * Deletes all sessions belonging to a user.
	 *
	 * Use this for "sign out everywhere". Note that
	 * {@link UserAPI#delete} already invalidates the user's sessions.
	 *
	 * @param userId - The id of the user whose sessions to delete.
	 * @returns `true` if at least one session was deleted, `false` otherwise.
	 * @throws The adapter's error if the adapter fails to delete the sessions.
	 */
	async invalidateAll(userId: string): Promise<boolean> {
		return this.adapter.deleteSessionsByUserId(userId);
	}

	/**
	 * Lists the active sessions of a user.
	 *
	 * Sessions that have exceeded the inactivity timeout are left out, even if
	 * they have not been deleted from the database yet. The secret hash is
	 * never returned.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const sessions = await nyx.session.listByUserId(userId);
	 * ```
	 *
	 * @param userId - The id of the user whose sessions to list.
	 * @returns The user's active sessions.
	 * @throws The adapter's error if the adapter fails to fetch the sessions.
	 */
	async listByUserId(userId: string): Promise<Session<SessionAttrs>[]> {
		const sessions = await this.adapter.findSessionsByUserId(userId);

		const now = new Date();
		return sessions
			.filter((session) => !this.inactivityTimeout.elapsedSince(session.lastVerifiedAt, now))
			.map((session) => this.toPublicSession(session));
	}

	/**
	 * Updates the attributes of a session of a user.
	 *
	 * Only the user's own sessions can be updated. A session that belongs to
	 * another user is left alone and `false` is returned, the same as for a
	 * session that does not exist.
	 *
	 * Fields set to `undefined` are ignored (no write happens), so build the
	 * update from a fresh object rather than reusing a deserialized one that
	 * may carry `undefined` fields. Pass `null` to clear a column.
	 *
	 * ### Example
	 *
	 * ```ts
	 * await nyx.session.updateAttributes(user.id, session.id, { ipAddress: "127.0.0.1" });
	 * ```
	 *
	 * @param userId - The id of the user the session must belong to.
	 * @param sessionId - The id of the session to update.
	 * @param attributes - The attributes to update. Reserved columns (`id`,
	 * `userId`, `secretHash`, `createdAt`, `lastVerifiedAt`) are ignored.
	 * @returns `true` if the session was updated, `false` if no session of that
	 * user matched or there was nothing to write.
	 * @throws The adapter's error if the adapter fails to update the session.
	 */
	async updateAttributes(userId: string, sessionId: string, attributes: Partial<S["select"]>): Promise<boolean> {
		return this.adapter.updateSessionById(userId, sessionId, {
			attributes: stripSessionReservedAttributes(attributes),
		});
	}

	private async checkSessionExpiry(session: DatabaseSession<S["select"]>, now: Date): Promise<DatabaseSession<S["select"]> | null> {
		if (this.inactivityTimeout.elapsedSince(session.lastVerifiedAt, now)) {
			// Best-effort cleanup: the session is expired regardless of
			// whether the deletion write succeeds or throws, so failures are
			// ignored and the row is retried on the next validation.
			await this.adapter.deleteSessionById(session.userId, session.id).catch((_err) => {});
			return null;
		}
		return session;
	}

	// Performs the same cryptographic work as the real secret verification
	// (SHA-256 hash + constant-time comparison) against a static dummy hash,
	// and discards the result. This narrows the timing oracle on session id
	// existence: the "session not found" and "session found, wrong secret"
	// paths differ only in the database lookup cost, not in the hashing work.
	private async compareWithDummySecret(secret: string): Promise<void> {
		const secretHash = await hashSecret(secret);
		void constantTimeEqual(secretHash, DUMMY_SECRET_HASH);
	}

	private toPublicSession(session: DatabaseSession<S["select"]>, lastVerifiedAt: Date = session.lastVerifiedAt): Session<SessionAttrs> {
		// The mapped attributes are spread first so they can never override the
		// base fields managed by nyx-auth (id, userId, createdAt, lastVerifiedAt).
		return {
			...this.mapSessionAttributes(session.attributes),
			id: session.id,
			userId: session.userId,
			createdAt: session.createdAt,
			lastVerifiedAt,
		};
	}
}

/**
 * Unmapped, server-side access to stored session records, accessed through
 * `nyx.session.raw.*`.
 *
 * The results contain the secret hash and every stored attribute, including
 * the ones `mapSessionAttributes` hides. Never return them, or values taken
 * from them, to a client. Unlike {@link SessionAPI#listByUserId} and
 * {@link SessionAPI#validateToken}, expired sessions are returned as stored.
 *
 * @typeParam S - Session {@link Attributes} of the adapter.
 * @typeParam U - User {@link Attributes} of the adapter.
 */
export class RawSessionAPI<S extends Attributes = Attributes, U extends Attributes = Attributes> {
	private readonly adapter: Adapter<S, U>;

	constructor(adapter: Adapter<S, U>) {
		this.adapter = adapter;
	}

	/**
	 * Fetches a stored session by its id, without applying `mapSessionAttributes`.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const record = await nyx.session.raw.get(sessionId);
	 * ```
	 *
	 * @param id - The id of the session to fetch.
	 * @returns The stored session (including the secret hash), or `null` if no
	 * session with that id exists or its user is missing.
	 * @throws The adapter's error if the adapter fails to fetch the session.
	 */
	async get(id: string): Promise<DatabaseSession<S["select"]> | null> {
		const combined = await this.adapter.findSessionWithUserById(id);
		return combined?.session ?? null;
	}

	/**
	 * Fetches every stored session of a user, without applying `mapSessionAttributes`.
	 *
	 * @param userId - The id of the user whose sessions to fetch.
	 * @returns The stored sessions (including secret hashes).
	 * @throws The adapter's error if the adapter fails to fetch the sessions.
	 */
	async listByUserId(userId: string): Promise<DatabaseSession<S["select"]>[]> {
		return this.adapter.findSessionsByUserId(userId);
	}
}
