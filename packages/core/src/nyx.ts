import type { Adapter } from "./adapter/adapter";
import { createSafeLogger, type Logger } from "./logger";
import { type AccessTokenOptions, AccessTokens } from "./session/access-token";
import { SessionAPI } from "./session/session-api";
import { TimeSpan } from "./time-span";
import type { AdapterSessionAttributes, AdapterUserAttributes, MappedSessionAttributes, MappedUserAttributes } from "./types";
import { UserAPI } from "./user/user-api";

/**
 * Configuration options for the {@link Nyx} instance.
 *
 * Every type parameter is inferred, so there is no need to pass them.
 *
 * @typeParam A - The adapter, which determines the attributes stored on sessions and users.
 * @typeParam SessionAttrs - Session attributes exposed to the application, returned by `mapSessionAttributes`.
 * @typeParam UserAttrs - User attributes exposed to the application, returned by `mapUserAttributes`.
 */
export interface NyxOptions<A extends Adapter, SessionAttrs extends MappedSessionAttributes, UserAttrs extends MappedUserAttributes> {
	/** The database adapter used to persist sessions and users. */
	adapter: A & Adapter<AdapterSessionAttributes<A>, AdapterUserAttributes<A>>;
	/**
	 * Receives the failures of best-effort writes and the reasons session
	 * tokens are rejected, e.g. `console`. Errors thrown to the application
	 * are not logged.
	 *
	 * @defaultValue `undefined`, nothing is logged
	 */
	logger?: Logger;
	session: {
		/**
		 * How long a session stays valid after its last verified activity.
		 * Using the session extends it, up to `absoluteTimeout` if it is set.
		 *
		 * @defaultValue {@link TimeSpan} of 10 days (`new TimeSpan(10, "d")`),
		 * or no inactivity timeout if `absoluteTimeout` is set
		 */
		inactivityTimeout?: TimeSpan;
		/**
		 * How long a session stays valid after its creation, no matter how
		 * much it is used. Set `inactivityTimeout` too to also expire unused
		 * sessions earlier.
		 *
		 * @defaultValue `undefined`, sessions in use never expire
		 */
		absoluteTimeout?: TimeSpan;
		/**
		 * How often the `lastVerifiedAt` column is refreshed during validation.
		 *
		 * @defaultValue {@link TimeSpan} of 1 hour (`new TimeSpan(1, "h")`)
		 */
		activityCheckInterval?: TimeSpan;
		/**
		 * Enables access tokens: short-lived JWTs holding the session, verified
		 * without the database. The session token then acts as the refresh token.
		 *
		 * @defaultValue `undefined`, access tokens are disabled
		 */
		accessToken?: AccessTokenOptions;
		/**
		 * Maps the session attributes stored in the database to the attributes
		 * exposed to the application.
		 *
		 * Use this to strip sensitive columns (e.g. IP address, device name)
		 * from the values returned by {@link SessionAPI#validateToken}.
		 * The keys set by nyx-auth (`id`, `createdAt`, `lastVerifiedAt` and
		 * `user`) cannot be returned.
		 */
		mapSessionAttributes: (attributes: AdapterSessionAttributes<A>["select"]) => SessionAttrs;
	};
	user: {
		/**
		 * Generates the id for new users.
		 *
		 * @defaultValue `() => crypto.randomUUID()`
		 */
		createId?: () => string;
		/**
		 * Maps the user attributes stored in the database to the attributes
		 * exposed to the application.
		 *
		 * Use this to strip sensitive columns (e.g. password hash) from the
		 * values returned by the user API and from `session.user`. The `id` key
		 * is set by nyx-auth and cannot be returned.
		 */
		mapUserAttributes: (attributes: AdapterUserAttributes<A>["select"]) => UserAttrs;
	};
}

/**
 * The main entry point of nyx-auth. Manages sessions and users through a
 * database adapter.
 *
 * ### Example
 *
 * ```ts
 * import { Nyx } from "@nyx-auth/core";
 * import { sqliteAdapter } from "@nyx-auth/drizzle-adapter/sqlite";
 *
 * export const nyx = new Nyx({
 * 	adapter: sqliteAdapter({ db, tables: { sessions, users } }),
 * 	session: {
 * 		mapSessionAttributes: (attributes) => ({
 * 			ipAddress: attributes.ipAddress,
 * 		}),
 * 	},
 * 	user: {
 * 		mapUserAttributes: (attributes) => ({
 * 			email: attributes.email,
 * 		}),
 * 	},
 * });
 * ```
 */
export class Nyx<A extends Adapter, SessionAttrs extends MappedSessionAttributes, UserAttrs extends MappedUserAttributes> {
	/**
	 * The session API. Create, validate, invalidate and update sessions.
	 */
	readonly session: SessionAPI<AdapterSessionAttributes<A>, AdapterUserAttributes<A>, SessionAttrs, UserAttrs>;

	/**
	 * The user API. Create, fetch, update and delete users.
	 */
	readonly user: UserAPI<AdapterUserAttributes<A>, UserAttrs>;

	/**
	 * Creates a new nyx-auth instance.
	 *
	 * @param options - Configuration for the instance, see {@link NyxOptions}.
	 * @throws {Error} If a `session` time span is less than or equal to zero, if `activityCheckInterval` is greater than or equal to `inactivityTimeout`, if `inactivityTimeout` is greater than or equal to `absoluteTimeout`, or if `accessToken.expiresIn` is under a second or not less than both timeouts.
	 * @throws {NyxError} With the code `JWT_ERROR` if `accessToken.key` is unsuitable, with a `JWTError` as the `cause`.
	 */
	constructor(options: NyxOptions<A, SessionAttrs, UserAttrs>) {
		const { absoluteTimeout } = options.session;
		const inactivityTimeout = options.session.inactivityTimeout ?? (absoluteTimeout ? undefined : new TimeSpan(10, "d"));
		const activityCheckInterval = options.session.activityCheckInterval ?? new TimeSpan(1, "h");

		if (inactivityTimeout && inactivityTimeout.milliseconds() <= 0) {
			throw new Error("Nyx: session.inactivityTimeout must be greater than zero");
		}
		if (absoluteTimeout && absoluteTimeout.milliseconds() <= 0) {
			throw new Error("Nyx: session.absoluteTimeout must be greater than zero");
		}
		if (activityCheckInterval.milliseconds() <= 0) {
			throw new Error("Nyx: session.activityCheckInterval must be greater than zero");
		}
		if (inactivityTimeout && activityCheckInterval.milliseconds() >= inactivityTimeout.milliseconds()) {
			throw new Error("Nyx: session.activityCheckInterval must be less than session.inactivityTimeout");
		}
		if (inactivityTimeout && absoluteTimeout && inactivityTimeout.milliseconds() >= absoluteTimeout.milliseconds()) {
			throw new Error("Nyx: session.inactivityTimeout must be less than session.absoluteTimeout");
		}

		const { accessToken } = options.session;
		const accessTokenExpiresIn = accessToken?.expiresIn ?? new TimeSpan(5, "m");
		if (accessToken) {
			// JWT dates are in whole seconds
			if (accessTokenExpiresIn.seconds() < 1) {
				throw new Error("Nyx: session.accessToken.expiresIn must be at least one second");
			}
			for (const [name, timeout] of Object.entries({ inactivityTimeout, absoluteTimeout })) {
				if (timeout && accessTokenExpiresIn.milliseconds() >= timeout.milliseconds()) {
					throw new Error(`Nyx: session.accessToken.expiresIn must be less than session.${name}`);
				}
			}
		}

		const createId = options.user.createId ?? (() => crypto.randomUUID());

		this.session = new SessionAPI(
			options.adapter,
			{ inactivity: inactivityTimeout, absolute: absoluteTimeout },
			activityCheckInterval,
			options.session.mapSessionAttributes,
			options.user.mapUserAttributes,
			createSafeLogger(options.logger),
			accessToken && new AccessTokens({ ...accessToken, expiresIn: accessTokenExpiresIn })
		);
		this.user = new UserAPI(options.adapter, createId, options.user.mapUserAttributes);
	}
}
