/**
 * @packageDocumentation
 *
 * The plugins of nyx-auth, for the `plugins` option of `Nyx`. Bundlers only
 * include the ones you import.
 *
 * ```ts
 * import { Nyx } from "@nyx-auth/core";
 * import { password } from "@nyx-auth/core/plugins";
 *
 * const nyx = new Nyx({
 * 	// ...
 * 	plugins: [password({ identifiers: ["email"], hashField: "passwordHash" })],
 * });
 *
 * const verified = await nyx.auth.password.verify("email", email, input);
 * ```
 */
export { type PasswordAPI, type PasswordOptions, type PasswordPlugin, password } from "./password";
export type { PasswordErrorCode } from "./password/error";
export type { PasswordHasher } from "./password/hasher";
export { webCryptoHasher } from "./password/web-crypto-hasher";
