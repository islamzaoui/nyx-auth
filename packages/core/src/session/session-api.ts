import { AdapterError } from "../adapter/error";
import type { Attributes, SessionColumns, UserColumns } from "../adapter/models";
import { type Store, sessionAttributes } from "../adapter/store";
import { NyxError, toNyxError } from "../errors";
import { describeError, type Logger } from "../logger";
import type { Nyx, NyxOptions } from "../nyx";
import type { TimeSpan } from "../time-span";
import type { AccessTokenSession, MappedSessionAttributes, MappedUserAttributes, NyxSession } from "../types";
import { toNyxUser } from "../user/to-nyx-user";
import type { UserAPI } from "../user/user-api";
import { stripSessionReservedAttributes } from "../utils/attributes";
import type { AccessTokens } from "./access-token";
import { constantTimeEqual, generateSessionId, generateSessionSecret, hashSecret } from "./crypto";

// Looser than the tokens created now, so those from versions with other lengths stay valid.
const SESSION_TOKEN_PATTERN = /^[a-kmnp-z2-9]{20,64}\.[a-kmnp-z2-9]{20,64}$/;

// Fixed hash used to equalize the timing of `validateToken` between the
// "session not found" and "wrong secret" paths (see `compareWithDummySecret`).
// Any fixed 32-byte value would do — it never matches a real secret, it only
// exists so `constantTimeEqual` runs its full byte loop at the same cost as
// the real comparison.
const DUMMY_SECRET_HASH = new Uint8Array(32);

/** A session expires as soon as one of the timeouts has elapsed. */
interface SessionTimeouts {
	/** Measured from `lastVerifiedAt`. */
	inactivity: TimeSpan | undefined;
	/** Measured from `createdAt`. */
	absolute: TimeSpan | undefined;
}

/**
 * The session API, accessed through `nyx.session.*` on a {@link Nyx} instance.
 *
 * Handles creating, validating, invalidating and updating sessions. Public
 * methods throw a {@link NyxError} on failure.
 *
 * @typeParam A - Session {@link Attributes} of the adapter.
 * @typeParam UA - User {@link Attributes} of the adapter.
 * @typeParam SessionAttrs - Session attributes exposed to the application.
 * @typeParam UserAttrs - User attributes exposed to the application.
 */
export class SessionAPI<
	A extends Attributes,
	UA extends Attributes,
	SessionAttrs extends MappedSessionAttributes,
	UserAttrs extends MappedUserAttributes,
> {
	private readonly store: Store;
	private readonly timeouts: SessionTimeouts;
	private readonly activityCheckInterval: TimeSpan;
	private readonly mapSessionAttributes: (attributes: A["select"]) => SessionAttrs;
	private readonly mapUserAttributes: (attributes: UA["select"]) => UserAttrs;
	private readonly logger: Logger;
	private readonly accessTokens: AccessTokens | undefined;

	constructor(
		store: Store,
		timeouts: SessionTimeouts,
		activityCheckInterval: TimeSpan,
		mapSessionAttributes: (attributes: A["select"]) => SessionAttrs,
		mapUserAttributes: (attributes: UA["select"]) => UserAttrs,
		logger: Logger,
		accessTokens: AccessTokens | undefined
	) {
		this.store = store;
		this.timeouts = timeouts;
		this.activityCheckInterval = activityCheckInterval;
		this.mapSessionAttributes = mapSessionAttributes;
		this.mapUserAttributes = mapUserAttributes;
		this.logger = logger;
		this.accessTokens = accessTokens;
	}

	/**
	 * Creates a new session for a user and returns the session token and value.
	 *
	 * The token is the credential to give to the client (e.g. via a cookie) —
	 * it contains the session secret and can only be seen once. The session
	 * value is the same {@link NyxSession} that {@link SessionAPI#validateToken}
	 * returns, so its user is fetched before the session is inserted.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const result = await nyx.session.create(userId, { ipAddress: "127.0.0.1" });
	 * setCookie(c, "session", result.token, {
	 * 	httpOnly: true,
	 * 	secure: true,
	 * 	sameSite: "Lax",
	 * 	path: "/",
	 * 	maxAge: 60 * 60 * 24 * 10, // same as the session timeout
	 * });
	 * ```
	 *
	 * @param userId - The id of the user the session belongs to.
	 * @param attributes - Session attributes to store.
	 * @returns The session token and value.
	 * @throws {NyxError} If the operation fails, with the code
	 * `USER_NOT_FOUND` if the user does not exist.
	 */
	async create(userId: string, attributes: A["insert"]): Promise<{ token: string; value: NyxSession<SessionAttrs, UserAttrs> }> {
		try {
			// Not left to the insert below: databases that don't enforce foreign
			// keys would store a session that can never be validated.
			const user = await this.store.users.findUnique({ where: { id: userId } });
			if (!user) throw new NyxError({ code: "USER_NOT_FOUND" });

			const now = new Date();

			const id = generateSessionId();
			const secret = generateSessionSecret();
			const secretHash = await hashSecret(secret);

			const token = `${id}.${secret}`;

			const insertResult = await this.store.sessions.create({
				data: { ...stripSessionReservedAttributes(attributes), id, userId, secretHash, createdAt: now, lastVerifiedAt: now },
			});

			return {
				token,
				value: this.toNyxSession(insertResult, user),
			};
		} catch (cause) {
			if (await this.isUserMissing(userId, cause)) throw new NyxError({ code: "USER_NOT_FOUND", cause });
			throw toNyxError(cause);
		}
	}

	/**
	 * Validates a session token and returns the session, including its user.
	 *
	 * - Returns `null` when the token is malformed, the session does not
	 *   exist, the secret is wrong, or the session has expired.
	 * - Deletes expired sessions and refreshes `lastVerifiedAt` when the
	 *   {@link NyxOptions.session.activityCheckInterval} has elapsed. Both
	 *   are best-effort writes: failures never change the validation result,
	 *   and are reported to {@link NyxOptions.logger}.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const session = await nyx.session.validateToken(token);
	 * if (!session) {
	 * 	// not authenticated
	 * }
	 * session.user.id;
	 * ```
	 *
	 * @param token - The session token, e.g. read from a cookie.
	 * @returns The validated session, or `null` if invalid.
	 * @throws {NyxError} If the operation fails.
	 */
	async validateToken(token: string): Promise<NyxSession<SessionAttrs, UserAttrs> | null> {
		try {
			return await this.validateTokenInternal(token);
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	private async validateTokenInternal(token: string): Promise<NyxSession<SessionAttrs, UserAttrs> | null> {
		if (!SESSION_TOKEN_PATTERN.test(token)) {
			this.logger.debug("Nyx: session token rejected: malformed");
			return null;
		}

		const tokenParts = token.split(".");
		const sessionId = tokenParts[0];
		const sessionSecret = tokenParts[1];
		if (!sessionId || !sessionSecret) return null;

		const now = new Date();

		const dbSession = await this.store.sessions.findUnique({ where: { id: sessionId }, include: { $user: true } });
		const dbUser = dbSession?.$user;
		// The user can be missing if it was deleted without its sessions. A hash
		// that isn't binary comes from a column of the wrong type, and could never
		// match: failing here would tell that the session exists.
		if (!dbSession || !dbUser || !(dbSession.secretHash instanceof Uint8Array)) {
			// Timing equalization: the real path below hashes the supplied
			// secret and constant-time compares it against the stored hash.
			// Returning early here would make the "session id not found" case
			// measurably faster than the "wrong secret" case, letting an
			// attacker probe which session ids exist via response timing.
			// This equalizes the post-query crypto; the database lookup itself
			// (joined row + mapping vs a miss) still differs slightly, so the
			// oracle is narrowed rather than eliminated.
			await this.compareWithDummySecret(sessionSecret);
			this.logger.debug(`Nyx: session token rejected: session or user not found (session ${sessionId})`);
			return null;
		}

		// The session ID is not a credential — the secret is the proof. Verify
		// it before any state mutation (expiry deletion) so the session can
		// only be acted upon by its holder. This also keeps the hashing work
		// uniform across all "session found" paths, matching the dummy-hash
		// path above.
		const tokenSecretHash = await hashSecret(sessionSecret);
		const validSecret = constantTimeEqual(tokenSecretHash, dbSession.secretHash);
		if (!validSecret) {
			// Same level as when the session is not found, so logging doesn't widen the timing
			// difference between the two paths.
			this.logger.debug(`Nyx: session token rejected: wrong secret (session ${sessionId})`);
			return null;
		}

		const activeSession = await this.checkSessionExpiry(dbSession, now);
		if (!activeSession) {
			this.logger.debug(`Nyx: session token rejected: session expired (session ${sessionId})`);
			return null;
		}

		let lastVerifiedAt = dbSession.lastVerifiedAt;
		if (this.activityCheckInterval.elapsedSince(dbSession.lastVerifiedAt, now)) {
			// The refresh is a best-effort write: if it fails, the session stays
			// valid and keeps its previous lastVerifiedAt.
			try {
				await this.store.sessions.updateMany({ where: { id: dbSession.id }, data: { lastVerifiedAt: now } });
				lastVerifiedAt = now;
			} catch (error) {
				this.logger.warn(`Nyx: failed to refresh lastVerifiedAt (session ${sessionId}): ${describeError(error)}`);
			}
		}

		return this.toNyxSession({ ...dbSession, lastVerifiedAt }, dbUser);
	}

	/**
	 * Creates an access token for a session: a short-lived JWT holding the
	 * session, to verify with {@link SessionAPI#verifyAccessToken}.
	 *
	 * Call it after {@link SessionAPI#create}. Later on, use
	 * {@link SessionAPI#refresh}, which checks that the session still exists.
	 * Never pass a session read from an access token, as that would extend the
	 * access of a revoked session.
	 *
	 * The token is signed but not encrypted: its holder can read every mapped
	 * attribute.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const { token: refreshToken, value } = await nyx.session.create(userId, {});
	 * const accessToken = await nyx.session.createAccessToken(value);
	 * ```
	 *
	 * @param session - The session returned by `create` or `validateToken`.
	 * @returns The access token. It never outlives the session.
	 * @throws {NyxError} If the operation fails, with the code
	 * `ACCESS_TOKENS_DISABLED` if `session.accessToken` is not configured.
	 */
	async createAccessToken(session: NyxSession<SessionAttrs, UserAttrs>): Promise<string> {
		try {
			return await this.requireAccessTokens().create(session, this.sessionExpiresAt(session));
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	/**
	 * Verifies an access token and returns the session in it, without using the
	 * database.
	 *
	 * The session is as it was when the token was created: invalidating it, or
	 * updating its attributes or user, has no effect until the token expires.
	 * Use {@link SessionAPI#validateToken} where that matters.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const session = await nyx.session.verifyAccessToken(accessToken);
	 * if (!session) {
	 * 	// refresh, or not authenticated
	 * }
	 * ```
	 *
	 * @param accessToken - The access token.
	 * @returns The session, or `null` if the token is invalid or expired.
	 * Attributes went through JSON, so mapped dates are strings.
	 * @throws {NyxError} If the operation fails, with the code
	 * `ACCESS_TOKENS_DISABLED` if `session.accessToken` is not configured.
	 */
	async verifyAccessToken(accessToken: string): Promise<AccessTokenSession<SessionAttrs, UserAttrs> | null> {
		try {
			return await this.requireAccessTokens().verify<SessionAttrs, UserAttrs>(accessToken);
		} catch (cause) {
			if (NyxError.is("JWT_ERROR", cause)) {
				this.logger.debug(`Nyx: access token rejected: ${describeError(cause.cause)}`);
				return null;
			}
			throw toNyxError(cause);
		}
	}

	/**
	 * Validates a session token, used as the refresh token, and creates a new
	 * access token with the current session and user.
	 *
	 * The session token itself stays the same, so concurrent refreshes are safe.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const refreshed = await nyx.session.refresh(refreshToken);
	 * if (!refreshed) {
	 * 	// not authenticated
	 * }
	 * ```
	 *
	 * @param token - The session token returned by {@link SessionAPI#create}.
	 * @returns The access token and session, or `null` if the session token is
	 * invalid, see {@link SessionAPI#validateToken}.
	 * @throws {NyxError} If the operation fails, with the code
	 * `ACCESS_TOKENS_DISABLED` if `session.accessToken` is not configured.
	 */
	async refresh(token: string): Promise<{ accessToken: string; session: NyxSession<SessionAttrs, UserAttrs> } | null> {
		try {
			const accessTokens = this.requireAccessTokens();
			const session = await this.validateTokenInternal(token);
			if (!session) return null;

			return { accessToken: await accessTokens.create(session, this.sessionExpiresAt(session)), session };
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	/**
	 * Deletes a session by its id.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const session = await nyx.session.validateToken(token);
	 * if (session) {
	 * 	await nyx.session.invalidate(session.id);
	 * }
	 * ```
	 *
	 * @param id - The id of the session to delete.
	 * @returns `true` if the session was deleted, or `false` if it did not exist.
	 * @throws {NyxError} If the operation fails.
	 */
	async invalidate(id: string): Promise<boolean> {
		try {
			return (await this.store.sessions.deleteMany({ where: { id } })).count > 0;
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	/**
	 * Deletes all expired sessions.
	 *
	 * A session is expired when it has exceeded the inactivity timeout or the
	 * absolute timeout, whichever are configured — the same check used during
	 * validation. Expired sessions are normally only deleted lazily when their
	 * token is re-presented, so call this regularly (e.g. on a cron job) to
	 * stop stale rows from accumulating.
	 *
	 * @returns The number of sessions deleted.
	 * @throws {NyxError} If the operation fails.
	 */
	async invalidateExpiredSessions(): Promise<number> {
		try {
			const { inactivity, absolute } = this.timeouts;
			const now = Date.now();
			const { count } = await this.store.sessions.deleteMany({
				where: {
					// Never empty, as at least one timeout is always set
					OR: [
						...(inactivity ? [{ lastVerifiedAt: { lte: new Date(now - inactivity.milliseconds()) } }] : []),
						...(absolute ? [{ createdAt: { lte: new Date(now - absolute.milliseconds()) } }] : []),
					],
				},
			});
			return count;
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	/**
	 * Deletes all sessions belonging to a user.
	 *
	 * Use this for "sign out everywhere". Note that
	 * {@link UserAPI#delete} already invalidates the user's sessions.
	 *
	 * @param userId - The id of the user whose sessions to delete.
	 * @returns `true` if at least one session was deleted, or `false` otherwise.
	 * @throws {NyxError} If the operation fails.
	 */
	async invalidateAll(userId: string): Promise<boolean> {
		try {
			return (await this.store.sessions.deleteMany({ where: { userId } })).count > 0;
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	/**
	 * Updates the attributes of a session.
	 *
	 * Fields set to `undefined` are ignored (no write happens), so build the
	 * update from a fresh object rather than reusing a deserialized one that
	 * may carry `undefined` fields. Pass `null` to clear a column.
	 *
	 * @param sessionId - The id of the session to update.
	 * @param attributes - The attributes to update. Reserved columns (`id`,
	 * `userId`, `secretHash`, `createdAt`, `lastVerifiedAt`) are ignored.
	 * @throws {NyxError} If the operation fails.
	 */
	async updateAttributes(sessionId: string, attributes: Partial<A["insert"]>): Promise<void> {
		try {
			const data = stripSessionReservedAttributes(attributes);
			if (Object.keys(data).length > 0) await this.store.sessions.updateMany({ where: { id: sessionId }, data });
		} catch (cause) {
			throw toNyxError(cause);
		}
	}

	/** Whether a session could not be inserted because its user was deleted in the meantime, rather than for another foreign key. */
	private async isUserMissing(userId: string, cause: unknown): Promise<boolean> {
		if (!(cause instanceof AdapterError) || cause.code !== "FOREIGN_KEY_VIOLATION") return false;
		try {
			return (await this.store.users.findUnique({ where: { id: userId }, select: { id: true } })) === null;
		} catch {
			// PostgreSQL rejects any other query of a transaction that failed
			return false;
		}
	}

	private requireAccessTokens(): AccessTokens {
		if (!this.accessTokens) throw new NyxError({ code: "ACCESS_TOKENS_DISABLED" });
		return this.accessTokens;
	}

	/** When the session expires if it isn't used again, in milliseconds. */
	private sessionExpiresAt(session: Pick<NyxSession, "createdAt" | "lastVerifiedAt">): number {
		const { inactivity, absolute } = this.timeouts;
		return Math.min(
			inactivity ? session.lastVerifiedAt.getTime() + inactivity.milliseconds() : Number.POSITIVE_INFINITY,
			absolute ? session.createdAt.getTime() + absolute.milliseconds() : Number.POSITIVE_INFINITY
		);
	}

	private async checkSessionExpiry(session: SessionColumns, now: Date): Promise<SessionColumns | null> {
		const { inactivity, absolute } = this.timeouts;
		if (inactivity?.elapsedSince(session.lastVerifiedAt, now) || absolute?.elapsedSince(session.createdAt, now)) {
			// Best-effort cleanup: the session is expired regardless of
			// whether the deletion write succeeds, so failures are
			// only logged and the row is retried on the next validation.
			await this.store.sessions.deleteMany({ where: { id: session.id } }).catch((error) => {
				this.logger.warn(`Nyx: failed to delete an expired session (session ${session.id}): ${describeError(error)}`);
			});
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

	private toNyxSession({ $user: _, ...session }: SessionColumns & { $user?: unknown }, user: UserColumns): NyxSession<SessionAttrs, UserAttrs> {
		// The mapped attributes are spread first so they can never override the
		// fields managed by nyx-auth (id, createdAt, lastVerifiedAt, user).
		return {
			...this.mapSessionAttributes(sessionAttributes<A["select"]>(session)),
			id: session.id,
			createdAt: session.createdAt,
			lastVerifiedAt: session.lastVerifiedAt,
			user: toNyxUser(user, this.mapUserAttributes),
		};
	}
}
