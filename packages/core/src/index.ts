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
 * const result = await nyx.session.validateToken(created.token);
 *
 * // Invalid configuration throws a NyxError, narrow on its code
 * // try { new Nyx({ ... }) } catch (error) { if (error instanceof NyxError) { ... } }
 * ```
 */
export type {
	Adapter,
	AnyAdapter,
	Attributes,
	DatabaseSession,
	DatabaseUser,
	DeleteExpiredSessionsOptions,
	InferSessionAttributes,
	InferUserAttributes,
	SessionUpdate,
	UserUniqueKey,
	UserUpdate,
} from "./adapter";
export type { RawSessionAPI, SessionAPI } from "./api/session";
export type { RawUserAPI, UserAPI } from "./api/user";
export { Nyx, type NyxOptions } from "./core";
export { AdapterError, type AdapterErrorCode, type ConstraintDetails, NyxError, type NyxErrorCode } from "./errors";
export { TimeSpan, type TimeSpanUnit } from "./time-span";
export type { Session, User } from "./utils/types";
