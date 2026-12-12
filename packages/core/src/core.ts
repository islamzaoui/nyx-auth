import type { Adapter, AnyAdapter, InferSessionAttributes, InferUserAttributes } from "./adapter";
import { SessionAPI } from "./api/session";
import { UserAPI } from "./api/user";
import { NyxError } from "./errors";
import { TimeSpan } from "./time-span";

/**
 * Configuration options for the {@link Nyx} instance.
 *
 * @typeParam TAdapter - The adapter type. Session and user attribute types are inferred from it.
 * @typeParam SessionAttrs - Attributes exposed to the application via `session.mapSessionAttributes`. Inferred from its return type; none when the mapper is omitted.
 * @typeParam UserAttrs - Attributes exposed to the application via `user.mapUserAttributes`. Inferred from its return type; none when the mapper is omitted.
 */
interface NyxOptionsBase<
	TAdapter extends AnyAdapter = Adapter,
	SessionAttrs extends object = Record<never, never>,
	UserAttrs extends object = Record<never, never>,
> {
	/** The database adapter used to persist sessions and users. */
	adapter: TAdapter;
	session?: {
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
		 * Maps the session attributes stored in the database to the attributes
		 * exposed to the application.
		 *
		 * Use this to strip sensitive columns (e.g. IP address, device name)
		 * from the values returned by {@link SessionAPI#validateToken}.
		 *
		 * @defaultValue `() => ({})`, which exposes no attributes
		 */
		mapSessionAttributes?: (databaseSessionAttributes: InferSessionAttributes<TAdapter>["select"]) => SessionAttrs;
	};
	user?: {
		/**
		 * Generates the id for new users.
		 *
		 * `crypto.randomUUID()` is a random UUIDv4. Time-ordered ids such as
		 * UUIDv7 (`Bun.randomUUIDv7()`, or the `uuidv7` package) keep new rows
		 * together in a B-tree primary key index and are worth considering for
		 * large user tables.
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
		 *
		 * @defaultValue `() => ({})`, which exposes no attributes
		 */
		mapUserAttributes?: (databaseUserAttributes: InferUserAttributes<TAdapter>["select"]) => UserAttrs;
	};
}

/**
 * Requires a mapper whose exposed attribute type has keys. Omitting it would
 * return `{}` where the type promises required attributes, so it is only
 * optional when nothing is exposed.
 */
type RequiredMappers<TAdapter extends AnyAdapter, SessionAttrs extends object, UserAttrs extends object> = ([keyof SessionAttrs] extends [never]
	? object
	: {
			session: {
				mapSessionAttributes: (databaseSessionAttributes: InferSessionAttributes<TAdapter>["select"]) => SessionAttrs;
			};
		}) &
	([keyof UserAttrs] extends [never]
		? object
		: {
				user: {
					mapUserAttributes: (databaseUserAttributes: InferUserAttributes<TAdapter>["select"]) => UserAttrs;
				};
			});

/**
 * The options accepted by {@link Nyx}. The mappers are required exactly when
 * the attribute types they produce have keys, so a typed `NyxOptions` variable
 * accepts the same configurations as an inline object literal.
 */
export type NyxOptions<
	TAdapter extends AnyAdapter = Adapter,
	SessionAttrs extends object = Record<never, never>,
	UserAttrs extends object = Record<never, never>,
> = NyxOptionsBase<TAdapter, SessionAttrs, UserAttrs> & RequiredMappers<TAdapter, SessionAttrs, UserAttrs>;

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
 * 	adapter: DrizzleAdapter.sqlite({ db, tables: { sessions, users }, uniqueKeys: ["email"] }),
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
 *
 * Both mappers are optional. Without them no session or user attributes are
 * exposed, which is the safe default.
 */
export class Nyx<
	TAdapter extends AnyAdapter = Adapter,
	SessionAttrs extends object = Record<never, never>,
	UserAttrs extends object = Record<never, never>,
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
	 * @throws {NyxError} with code `INVALID_OPTIONS` if `session.inactivityTimeout` or `session.activityCheckInterval` is less than or equal to zero, or if `activityCheckInterval` is greater than or equal to `inactivityTimeout`.
	 */
	constructor(options: NyxOptions<TAdapter, SessionAttrs, UserAttrs>) {
		const inactivityTimeout = options.session?.inactivityTimeout ?? new TimeSpan(10, "d");
		const activityCheckInterval = options.session?.activityCheckInterval ?? new TimeSpan(1, "h");

		if (inactivityTimeout.milliseconds() <= 0) {
			throw new NyxError("INVALID_OPTIONS", "Nyx: session.inactivityTimeout must be greater than zero");
		}
		if (activityCheckInterval.milliseconds() <= 0) {
			throw new NyxError("INVALID_OPTIONS", "Nyx: session.activityCheckInterval must be greater than zero");
		}
		if (activityCheckInterval.milliseconds() >= inactivityTimeout.milliseconds()) {
			throw new NyxError("INVALID_OPTIONS", "Nyx: session.activityCheckInterval must be less than session.inactivityTimeout");
		}

		const createId = options.user?.createId ?? (() => crypto.randomUUID());
		// Exposes nothing by default, so a forgotten mapper can never leak a column such as a password hash.
		const mapSessionAttributes = options.session?.mapSessionAttributes ?? (() => ({}) as SessionAttrs);
		const mapUserAttributes = options.user?.mapUserAttributes ?? (() => ({}) as UserAttrs);

		this.session = new SessionAPI(options.adapter, { inactivityTimeout, activityCheckInterval }, mapSessionAttributes, mapUserAttributes);
		this.user = new UserAPI(options.adapter, createId, mapUserAttributes);
	}
}
