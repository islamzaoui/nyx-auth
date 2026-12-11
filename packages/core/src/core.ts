import type { Adapter, AnyAdapter, InferSessionAttributes, InferUserAttributes } from "./adapter";
import { SessionAPI } from "./api/session";
import { UserAPI } from "./api/user";
import { TimeSpan } from "./time-span";

/**
 * Configuration options for the {@link Nyx} instance.
 *
 * @typeParam TAdapter - The adapter type. Session and user attribute types are inferred from it.
 * @typeParam SessionAttrs - Attributes exposed to the application via `session.mapSessionAttributes`. Inferred from its return type.
 * @typeParam UserAttrs - Attributes exposed to the application via `user.mapUserAttributes`. Inferred from its return type.
 */
export interface NyxOptions<
	TAdapter extends AnyAdapter = Adapter,
	SessionAttrs extends object = InferSessionAttributes<TAdapter>["select"],
	UserAttrs extends object = InferUserAttributes<TAdapter>["select"],
> {
	/** The database adapter used to persist sessions and users. */
	adapter: TAdapter;
	session: {
		/**
		 * How long a session stays valid after its last verified activity.
		 *
		 * @defaultValue {@link TimeSpan} of 10 days (`new TimeSpan(10, "d")`)
		 */
		inactivityTimeout?: TimeSpan;
		/**
		 * How often the `lastVerifiedAt` column is refreshed during validation.
		 *
		 * @defaultValue {@link TimeSpan} of 1 hour (`new TimeSpan(1, "h")`)
		 */
		activityCheckInterval?: TimeSpan;
		/**
		 * Returns the current time used for expiry checks, creation
		 * timestamps and `lastVerifiedAt` refresh.
		 *
		 * Session expiry is wall-clock based, so the default reads the
		 * system clock. Override this in tests to control time
		 * deterministically instead of sleeping against the real clock.
		 *
		 * @defaultValue `() => new Date()`
		 */
		now?: () => Date;
		/**
		 * Maps the session attributes stored in the database to the attributes
		 * exposed to the application.
		 *
		 * Use this to strip sensitive columns (e.g. IP address, device name)
		 * from the values returned by {@link SessionAPI#validateToken}.
		 */
		mapSessionAttributes: (databaseSessionAttributes: InferSessionAttributes<TAdapter>["select"]) => SessionAttrs;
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
		 * values returned by the user API.
		 */
		mapUserAttributes: (databaseUserAttributes: InferUserAttributes<TAdapter>["select"]) => UserAttrs;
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
 * import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";
 *
 * export const nyx = new Nyx({
 * 	adapter: DrizzleAdapter.sqlite({ db, tables: { sessions, users } }),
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
export class Nyx<
	TAdapter extends AnyAdapter = Adapter,
	SessionAttrs extends object = InferSessionAttributes<TAdapter>["select"],
	UserAttrs extends object = InferUserAttributes<TAdapter>["select"],
> {
	/**
	 * The session API. Create, validate, invalidate and update sessions.
	 *
	 * Access the inferred session type via `typeof nyx.session.$infer`.
	 */
	readonly session: SessionAPI<InferSessionAttributes<TAdapter>, InferUserAttributes<TAdapter>, SessionAttrs, UserAttrs>;

	/**
	 * The user API. Create, fetch, update and delete users.
	 *
	 * Access the inferred user type via `typeof nyx.user.$infer`.
	 */
	readonly user: UserAPI<InferUserAttributes<TAdapter>, UserAttrs>;

	/**
	 * Creates a new nyx-auth instance.
	 *
	 * @param options - Configuration for the instance, see {@link NyxOptions}.
	 * @throws {Error} If `session.inactivityTimeout` or `session.activityCheckInterval` is less than or equal to zero, or if `activityCheckInterval` is greater than or equal to `inactivityTimeout`.
	 */
	constructor(options: NyxOptions<TAdapter, SessionAttrs, UserAttrs>) {
		const inactivityTimeout = options.session.inactivityTimeout ?? new TimeSpan(10, "d");
		const activityCheckInterval = options.session.activityCheckInterval ?? new TimeSpan(1, "h");

		if (inactivityTimeout.milliseconds() <= 0) {
			throw new Error("Nyx: session.inactivityTimeout must be greater than zero");
		}
		if (activityCheckInterval.milliseconds() <= 0) {
			throw new Error("Nyx: session.activityCheckInterval must be greater than zero");
		}
		if (activityCheckInterval.milliseconds() >= inactivityTimeout.milliseconds()) {
			throw new Error("Nyx: session.activityCheckInterval must be less than session.inactivityTimeout");
		}

		const createId = options.user.createId ?? (() => crypto.randomUUID());
		const now = options.session.now ?? (() => new Date());

		this.session = new SessionAPI(
			options.adapter,
			inactivityTimeout,
			activityCheckInterval,
			now,
			options.session.mapSessionAttributes,
			options.user.mapUserAttributes
		);
		this.user = new UserAPI(options.adapter, createId, options.user.mapUserAttributes);
	}
}
