/**
 * @packageDocumentation
 *
 * The core library for nyx-auth. Provides session management and user
 * management on top of a database adapter.
 *
 * ### Installation
 *
 * ```sh
 * bun add @nyx-auth/core
 * ```
 *
 * ### Minimal setup
 *
 * ```ts
 * import { Nyx } from "@nyx-auth/core";
 *
 * const nyx = new Nyx({
 * 	adapter: myAdapter, // any {@link Adapter} implementation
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
 *
 * // Create a session and validate it later
 * const created = await nyx.session.create(userId, { ipAddress: "127.0.0.1" });
 * const session = await nyx.session.validateToken(created.token);
 * session?.user.id;
 * ```
 */
export type { Adapter, AdapterCondition, AdapterJoin, AdapterQuery, AdapterTable, AdapterTables, TableAttributes } from "./adapter/adapter";
export type { DatabaseRelation, DatabaseTable, DatabaseTableDefinitions, DatabaseTables } from "./adapter/database/tables";
export type {
	DatabaseClient,
	DatabaseFilter,
	DatabaseOrderBy,
	DatabaseTableClient,
	DatabaseUniqueWhere,
	DatabaseWhere,
} from "./adapter/database/types";
export { AdapterError, type AdapterErrorCode } from "./adapter/error";
export type { Attributes, SessionColumns, UserColumns } from "./adapter/models";
export { NyxError, type NyxErrorCode } from "./errors";
export { JWTError } from "./jwt/error";
export type { JwtKey } from "./jwt/jwt";
export type { Logger } from "./logger";
export { Nyx, type NyxOptions, type NyxTransaction } from "./nyx";
export type { NyxPlugin, PluginAPIs, PluginContext, PluginRequirements, PluginUser } from "./plugin";
export { NyxPluginError } from "./plugin/error";
export type { AccessTokenOptions } from "./session/access-token";
export { TimeSpan } from "./time-span";
export type { AccessTokenSession, InferAccessTokenSession, InferRawUser, InferSession, InferUser, NyxSession, NyxUser } from "./types";
export type { NormalizeUserAttributes } from "./user/normalize";
export type { RawUserAPI } from "./user/raw-user-api";
