import { NyxError } from "../../errors";
import { NyxPluginError } from "../../plugin/error";

/**
 * The `code` of the `NyxPluginError`s of the password plugin.
 *
 * - `HASHER_FAILED`: the hasher threw. The `cause` is its error.
 * - `INVALID_HASH`: `webCryptoHasher` was given a hash it did not create, e.g.
 *   one from another hasher.
 * - `UNKNOWN_IDENTIFIER`: `verify` was called with an identifier that is not in
 *   the `identifiers` option, which the types prevent.
 */
export type PasswordErrorCode = "HASHER_FAILED" | "INVALID_HASH" | "UNKNOWN_IDENTIFIER";

export function passwordError(code: PasswordErrorCode, details: { message?: string; cause?: unknown }): NyxError {
	return new NyxError({ code: "PLUGIN_ERROR", cause: new NyxPluginError({ plugin: "password", code, ...details }) });
}
