import { NyxError } from "../errors";

/**
 * The reason a JWT, or the key to sign and verify them, is invalid.
 *
 * Available as the {@link Error.cause} of a `NyxError` with the code `JWT_ERROR`.
 */
export class JWTError extends Error {
	override readonly name = "JWTError";
}

/** Creates the `NyxError` to throw for a reason. */
export function jwtError(reason: string): NyxError {
	return new NyxError({ code: "JWT_ERROR", cause: new JWTError(reason) });
}
