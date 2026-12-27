import type { Adapter, AdapterSessionAttributes, AdapterTablesAttributes, AdapterUserAttributes } from "./adapter/adapter";
import { Database } from "./adapter/database/client";
import { AdapterError } from "./adapter/error";
import { createStore } from "./adapter/store";
import { toNyxError } from "./errors";
import { createSafeLogger, type Logger } from "./logger";
import { type CheckPlugins, createPluginAPIs, type NyxPlugin, type PluginAPIs, type PluginHost } from "./plugin";
import { type AccessTokenOptions, AccessTokens } from "./session/access-token";
import { SessionAPI } from "./session/session-api";
import { TimeSpan } from "./time-span";
import type { MappedSessionAttributes, MappedUserAttributes } from "./types";
import { type NormalizeUserAttributes, UserNormalizer } from "./user/normalize";
import { UserAPI } from "./user/user-api";

/**
 * Configuration options for the {@link Nyx} instance.
 *
 * Every type parameter is inferred, so there is no need to pass them.
 *
 * @typeParam A - The adapter, which determines the attributes stored on sessions and users.
 * @typeParam SessionAttrs - Session attributes exposed to the application, returned by `mapSessionAttributes`.
 * @typeParam UserAttrs - User attributes exposed to the application, returned by `mapUserAttributes`.
 * @typeParam Plugins - The plugins, whose APIs are available in `nyx.auth`.
 */
export interface NyxOptions<
	A extends Adapter,
	SessionAttrs extends MappedSessionAttributes,
	UserAttrs extends MappedUserAttributes,
	Plugins extends readonly NyxPlugin[] = [],
> {
	/** The database adapter used to persist sessions and users. */
	adapter: A;
	/**
	 * Receives the failures of best-effort writes, the changes that could not
	 * be undone, and the reasons tokens and passwords are rejected, e.g.
	 * `console`. Errors thrown to the application are not logged.
	 *
	 * @defaultValue `undefined`, nothing is logged
	 */
	logger?: Logger;
	/**
	 * Plugins, such as ways to sign in. The API of each is available as
	 * `nyx.auth.<plugin id>`. The adapter must have the tables and
	 * columns they require, which is checked by the types.
	 *
	 * @defaultValue `[]`
	 */
	plugins?: Plugins & CheckPlugins<Plugins, AdapterUserAttributes<A>["select"], AdapterSessionAttributes<A>["select"], AdapterTablesAttributes<A>>;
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
		 * Normalizes attributes before they are stored or looked up, by name, e.g.
		 * `{ email: (email) => email.toLowerCase() }`. Not needed if the
		 * application already normalizes its input.
		 *
		 * Users stored before setting this must be updated to match, or lookups
		 * won't find them.
		 *
		 * @defaultValue `undefined`, values are used as given
		 */
		normalize?: NormalizeUserAttributes<AdapterUserAttributes<A>["select"]>;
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
export class Nyx<
	A extends Adapter,
	SessionAttrs extends MappedSessionAttributes,
	UserAttrs extends MappedUserAttributes,
	const Plugins extends readonly NyxPlugin[] = [],
> {
	/**
	 * The session API. Create, validate, invalidate and update sessions.
	 */
	readonly session: SessionAPI<AdapterSessionAttributes<A>, AdapterUserAttributes<A>, SessionAttrs, UserAttrs>;

	/**
	 * The user API. Create, fetch, update and delete users.
	 */
	readonly user: UserAPI<AdapterUserAttributes<A>, UserAttrs>;

	/**
	 * The APIs of the `plugins`, by plugin id.
	 */
	readonly auth: PluginAPIs<Plugins>;

	private readonly runTransaction: NyxTransaction<A, SessionAttrs, UserAttrs, Plugins>["transaction"];

	/**
	 * Creates a new nyx-auth instance.
	 *
	 * @param options - Configuration for the instance, see {@link NyxOptions}.
	 * @throws {Error} If a `session` time span is less than or equal to zero, if `activityCheckInterval` is greater than or equal to `inactivityTimeout`, if `inactivityTimeout` is greater than or equal to `absoluteTimeout`, or if `accessToken.expiresIn` is under a second or not less than both timeouts.
	 * @throws {NyxError} With the code `JWT_ERROR` if `accessToken.key` is unsuitable, with a `JWTError` as the `cause`, or `PLUGIN_ERROR` if two plugins have the same id, or if a plugin's table is missing from the adapter or is the users or sessions table, with a `NyxPluginError` as the `cause`.
	 */
	constructor(options: NyxOptions<A, SessionAttrs, UserAttrs, Plugins>) {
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

		const logger = createSafeLogger(options.logger);

		const plugins = options.plugins ?? [];
		const normalizer = new UserNormalizer(options.user.normalize);
		const accessTokens = accessToken && new AccessTokens({ ...accessToken, expiresIn: accessTokenExpiresIn });

		/** Creates the APIs on a database, which is the adapter's or a transaction of it. */
		const connect = (database: Database): Connection<SessionAPIOf<A, SessionAttrs, UserAttrs>, UserAPIOf<A, UserAttrs>> => {
			const store = createStore(database);
			return {
				session: new SessionAPI(
					store,
					{ inactivity: inactivityTimeout, absolute: absoluteTimeout },
					activityCheckInterval,
					options.session.mapSessionAttributes,
					options.user.mapUserAttributes,
					logger,
					accessTokens
				),
				user: new UserAPI(store, (run) => database.transaction((tx) => run(createStore(tx))), createId, options.user.mapUserAttributes, normalizer),
				database,
				transaction: (run) => database.transaction((tx) => run(connect(tx))),
			};
		};
		// `createPluginAPIs` returns the API of each plugin under its id, which its types can't express
		const createAuth = (host: PluginHost) => createPluginAPIs(plugins, host, logger) as PluginAPIs<Plugins>;

		const connection = connect(new Database(options.adapter, logger));
		this.session = connection.session;
		this.user = connection.user;
		this.auth = createAuth(connection);

		const toTransaction = (tx: typeof connection): NyxTransaction<A, SessionAttrs, UserAttrs, Plugins> => {
			let auth: PluginAPIs<Plugins> | undefined;
			return {
				session: tx.session,
				user: tx.user,
				get auth() {
					auth ??= createAuth(tx);
					return auth;
				},
				transaction: (run) => run(toTransaction(tx)),
			};
		};
		this.runTransaction = (run) => connection.transaction((tx) => run(toTransaction(tx)));
	}

	/**
	 * Saves the changes made with `tx` if the callback resolves, or undoes them
	 * all if it rejects, and throws its error. `tx` has the same APIs as the
	 * instance: `session`, `user` and `auth`.
	 *
	 * Use `tx` for everything in the callback, and don't do anything else in it
	 * that can't be done twice, such as sending an email: it runs again if
	 * concurrent changes got in the way.
	 *
	 * Don't handle the error of a failed query and carry on: PostgreSQL undoes
	 * the whole transaction after one, which then throws.
	 *
	 * ### Example
	 *
	 * ```ts
	 * const { token } = await nyx.transaction(async (tx) => {
	 * 	const user = await tx.user.create({ email });
	 * 	return tx.session.create(user.id, {});
	 * });
	 * ```
	 *
	 * @param run - Receives the APIs, and returns the result.
	 * @returns What `run` returns.
	 * @throws {NyxError} If the changes can't be saved, or whatever `run` throws.
	 */
	async transaction<Result>(run: (tx: NyxTransaction<A, SessionAttrs, UserAttrs, Plugins>) => Promise<Result>): Promise<Result> {
		try {
			return await this.runTransaction(run);
		} catch (cause) {
			// Anything else was thrown by the callback
			throw cause instanceof AdapterError ? toNyxError(cause) : cause;
		}
	}
}

type SessionAPIOf<A, SessionAttrs extends MappedSessionAttributes, UserAttrs extends MappedUserAttributes> = SessionAPI<
	AdapterSessionAttributes<A>,
	AdapterUserAttributes<A>,
	SessionAttrs,
	UserAttrs
>;
type UserAPIOf<A, UserAttrs extends MappedUserAttributes> = UserAPI<AdapterUserAttributes<A>, UserAttrs>;

/** The APIs on a database, or on a transaction of it. */
interface Connection<Session, User> {
	session: Session;
	user: User;
	database: Database;
	transaction<Result>(run: (tx: Connection<Session, User>) => Promise<Result>): Promise<Result>;
}

/** The APIs of a {@link Nyx} instance whose changes are saved or undone together, see {@link Nyx.transaction}. */
export interface NyxTransaction<
	A extends Adapter,
	SessionAttrs extends MappedSessionAttributes,
	UserAttrs extends MappedUserAttributes,
	Plugins extends readonly NyxPlugin[] = [],
> {
	readonly session: SessionAPIOf<A, SessionAttrs, UserAttrs>;
	readonly user: UserAPIOf<A, UserAttrs>;
	readonly auth: PluginAPIs<Plugins>;
	/** Runs the callback in the same transaction, so that code can take either `nyx` or `tx`. */
	transaction<Result>(run: (tx: NyxTransaction<A, SessionAttrs, UserAttrs, Plugins>) => Promise<Result>): Promise<Result>;
}
