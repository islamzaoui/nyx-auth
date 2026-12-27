import type { Database } from "../adapter/database/client";
import type { DatabaseTableDefinitions, DatabaseTables } from "../adapter/database/tables";
import type { DatabaseClient } from "../adapter/database/types";
import { AdapterError } from "../adapter/error";
import { NyxError, toNyxError } from "../errors";
import type { Logger } from "../logger";
import type { NyxUser } from "../types";
import { NyxPluginError } from "./error";

type Row = Record<string, unknown>;

/**
 * The columns and tables a plugin needs. Checked against the adapter's when the
 * plugin is passed to `new Nyx`.
 */
export interface PluginRequirements {
	/** Columns of the users table. */
	user?: object;
	/** Columns of the sessions table. */
	session?: object;
	/** Tables of the plugin's own, by the names it gives them. See `DatabaseTable`. */
	tables?: DatabaseTables;
}

/** The columns required from one table, or `object` if there are none. */
type RequiredColumns<Requires, Table extends "user" | "session"> = Requires extends { [Key in Table]: infer Columns extends object }
	? Columns
	: object;

/**
 * A user as plugins read it, with every stored attribute. Those the plugin
 * requires are typed, the others are `unknown`.
 *
 * It can hold sensitive attributes, so plugins must not return or log it.
 */
export type PluginUser<Requires extends PluginRequirements = PluginRequirements> = NyxUser<RequiredColumns<Requires, "user"> & Row>;

type RequiredTables<Requires> = Requires extends { tables: infer Tables extends DatabaseTables } ? Tables : Record<never, never>;

/**
 * What a plugin can use, passed to {@link NyxPlugin.init}.
 *
 * There is deliberately no way to create users or sessions: plugins return who
 * the user is, and the application decides what to do next.
 *
 * Methods throw a `NyxError` on failure, which plugins should let through.
 */
export interface PluginContext<Requires extends PluginRequirements = PluginRequirements> {
	user: {
		/** Reads users with every stored attribute, see `nyx.user.raw`. */
		raw: {
			get(id: string): Promise<PluginUser<Requires> | null>;
			findUnique(field: string, value: unknown): Promise<PluginUser<Requires> | null>;
		};
		updateAttributes(id: string, attributes: Partial<RequiredColumns<Requires, "user">> & Row): Promise<void>;
	};
	session: {
		/** Returns the ids of the session and its user, or `null` if the token is not valid. */
		validateToken(token: string): Promise<{ id: string; user: { id: string } } | null>;
		updateAttributes(id: string, attributes: Partial<RequiredColumns<Requires, "session">> & Row): Promise<void>;
		invalidate(id: string): Promise<boolean>;
		invalidateAll(userId: string): Promise<boolean>;
	};
	/** The tables the plugin requires, with queries in the style of Prisma. */
	db: DatabaseClient<RequiredTables<Requires>>;
	/**
	 * Saves the changes made with `tx` if the callback resolves, or undoes them
	 * all if it rejects, and throws its error. `tx` has everything `ctx` has, so
	 * it covers users, sessions and the plugin's tables.
	 *
	 * Only use `tx` in the callback, and don't do anything in it that can't be
	 * done twice, such as sending an email: it runs again if concurrent changes
	 * got in the way. Joins the transaction if there is one already.
	 */
	transaction<Result>(run: (tx: PluginContext<Requires>) => Promise<Result>): Promise<Result>;
	/** The application's logger. It never throws. */
	logger: Logger;
}

/**
 * A plugin for the `plugins` option of `Nyx`.
 *
 * Export a function that returns one, with an explicit return type, so that
 * applications get everything inferred.
 *
 * ### Example
 *
 * ```ts
 * export interface GreeterAPI {
 * 	greet(userId: string): Promise<string | null>;
 * }
 *
 * export function greeter(): NyxPlugin<"greeter", GreeterAPI, { user: { name: string } }> {
 * 	return {
 * 		id: "greeter",
 * 		init: (ctx) => ({
 * 			async greet(userId) {
 * 				const user = await ctx.user.raw.get(userId);
 * 				return user && `Hello ${user.name}`;
 * 			},
 * 		}),
 * 	};
 * }
 *
 * // new Nyx({ ..., plugins: [greeter()] })
 * await nyx.auth.greeter.greet(userId);
 * ```
 *
 * @typeParam Id - The key of the plugin's API in `nyx.auth`.
 * @typeParam API - The plugin's API.
 * @typeParam Requires - The columns and tables the plugin needs, see {@link PluginRequirements}.
 */
export type NyxPlugin<
	Id extends string = string,
	API extends object = object,
	Requires extends PluginRequirements = PluginRequirements,
> = NyxPluginBase<Id, API, Requires> &
	(Requires extends { tables: infer Tables extends DatabaseTables }
		? {
				/** The names of the plugin's tables in the adapter, and their relations. */
				tables: DatabaseTableDefinitions<Tables>;
			}
		: { tables?: DatabaseTableDefinitions<DatabaseTables> });

interface NyxPluginBase<Id extends string, API extends object, Requires extends PluginRequirements> {
	/** The key of the plugin's API in `nyx.auth`. Must be unique among the plugins of an instance. */
	id: Id;
	/**
	 * Creates the plugin's API. Called by the `Nyx` constructor, and again for
	 * each transaction of the application that uses the plugin. State to share
	 * between them belongs outside of it, in the function that creates the plugin.
	 */
	init(ctx: PluginContext<Requires>): API;
	/** Only carries the type of the requirements, never set it. */
	$requires?: Requires;
}

/** The type of `nyx.auth`: the API of each plugin, by plugin id. */
export type PluginAPIs<Plugins extends readonly NyxPlugin[]> = {
	readonly [Plugin in Plugins[number] as Plugin["id"]]: ReturnType<Plugin["init"]>;
};

type RequirementsOf<Plugin> = Plugin extends NyxPlugin<string, object, infer Requires> ? Requires : never;

/** The names in the adapter of the required tables that are missing, or whose columns don't match. */
type MissingTables<Required extends DatabaseTables, Tables> = {
	[Table in keyof Required]: Required[Table]["name"] extends infer Name extends keyof Tables
		? Tables[Name] extends { select: Required[Table]["select"]; insert: infer Insert }
			? [Required[Table]["insert"], keyof Required[Table]["insert"]] extends [Insert, keyof Insert]
				? never
				: Name
			: Name
		: Required[Table]["name"];
}[keyof Required];

/** Replaces the plugins whose requirements are not met by a type that explains the error. */
export type CheckPlugins<Plugins extends readonly NyxPlugin[], User, Session, Tables> = {
	[Index in keyof Plugins]: User extends RequiredColumns<RequirementsOf<Plugins[Index]>, "user">
		? Session extends RequiredColumns<RequirementsOf<Plugins[Index]>, "session">
			? [MissingTables<RequiredTables<RequirementsOf<Plugins[Index]>>, Omit<Tables, "users" | "sessions">>] extends [never]
				? Plugins[Index]
				: {
						error: "the adapter is missing tables required by this plugin, or their columns don't match";
						tables: MissingTables<RequiredTables<RequirementsOf<Plugins[Index]>>, Omit<Tables, "users" | "sessions">>;
					}
			: {
					error: "the sessions table is missing columns required by this plugin";
					requires: RequiredColumns<RequirementsOf<Plugins[Index]>, "session">;
				}
		: { error: "the users table is missing columns required by this plugin"; requires: RequiredColumns<RequirementsOf<Plugins[Index]>, "user"> };
};

/** An object type rather than `BaseUser`, so that it is assignable to one with unknown attributes. */
type AnyUser = { id: string };

/** What the contexts of plugins are made of. */
export interface PluginHost {
	user: {
		raw: { get(id: string): Promise<AnyUser | null>; findUnique(field: string, value: unknown): Promise<AnyUser | null> };
		updateAttributes(id: string, attributes: Row): Promise<void>;
	};
	session: PluginContext["session"];
	database: Database;
	transaction<Result>(run: (tx: PluginHost) => Promise<Result>): Promise<Result>;
}

/**
 * Initializes the plugins and returns the value of `nyx.auth`.
 *
 * @throws {NyxError} With the code `PLUGIN_ERROR` if two plugins have the same
 * id, or if the adapter doesn't have a table that one needs.
 */
export function createPluginAPIs(plugins: readonly NyxPlugin[], host: PluginHost, logger: Logger): Record<string, object> {
	const apis = new Map<string, object>();
	for (const plugin of plugins) {
		if (apis.has(plugin.id)) throw pluginError(plugin.id, "DUPLICATE_ID", `More than one plugin has the id "${plugin.id}"`);
		for (const { name } of Object.values(plugin.tables ?? {})) {
			if (!Object.hasOwn(host.database.tables, name)) throw pluginError(plugin.id, "MISSING_TABLE", `The adapter has no table named "${name}"`);
			// Another plugin's table is fine, but these have secrets, and `ctx.user` and `ctx.session` for the rest
			if (name === "users" || name === "sessions") throw pluginError(plugin.id, "RESERVED_TABLE", `Plugins can't use the ${name} table directly`);
		}
		apis.set(plugin.id, plugin.init(createContext(plugin, host, logger)));
	}
	return Object.fromEntries(apis);
}

/** Only has what the types list, so that plugins can't create users or sessions. */
function createContext(plugin: NyxPlugin, { user, session, database, transaction }: PluginHost, logger: Logger): PluginContext {
	return {
		user: {
			raw: {
				get: (id) => user.raw.get(id),
				findUnique: (field, value) => user.raw.findUnique(field, value),
			},
			updateAttributes: (id, attributes) => user.updateAttributes(id, attributes),
		},
		session: {
			validateToken: (token) => session.validateToken(token),
			updateAttributes: (id, attributes) => session.updateAttributes(id, attributes),
			invalidate: (id) => session.invalidate(id),
			invalidateAll: (userId) => session.invalidateAll(userId),
		},
		// Typed by `RequiredTables`, which the plugin's `tables` are checked against
		db: database.client(plugin.tables ?? {}, {
			toError: (error) => toNyxError(error, { FIELD_NOT_UNIQUE: "FIELD_NOT_UNIQUE" }),
		}) as PluginContext["db"],
		transaction: async (run) => {
			try {
				return await transaction((tx) => run(createContext(plugin, tx, logger)));
			} catch (cause) {
				// Anything else was thrown by the callback
				throw cause instanceof AdapterError ? toNyxError(cause) : cause;
			}
		},
		logger,
	};
}

function pluginError(plugin: string, code: string, message: string): NyxError {
	return new NyxError({ code: "PLUGIN_ERROR", cause: new NyxPluginError({ plugin, code, message }) });
}
