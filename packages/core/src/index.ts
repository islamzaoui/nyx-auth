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
export {
	type Adapter,
	AdapterError,
	type AdapterErrorCode,
	type Attributes,
	type DatabaseSession,
	type DatabaseSessionUpdate,
	type DatabaseSessionWithUser,
	type DatabaseUser,
	type DatabaseUserUpdate,
	type SessionExpiryCutoffs,
} from "./adapter";
export type { RawUserAPI } from "./api/raw-user";
export { Nyx, type NyxOptions } from "./core";
export { NyxError, type NyxErrorCode } from "./errors";
export type { Logger } from "./logger";
export { TimeSpan } from "./time-span";
export type { InferRawUser, InferSession, InferUser, NyxSession, NyxUser } from "./types";
