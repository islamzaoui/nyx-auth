import { jwtError } from "../jwt/error";
import { isRecord, Jwt, type JwtKey } from "../jwt/jwt";
import type { TimeSpan } from "../time-span";
import type { AccessTokenSession, NyxSession } from "../types";

/** Configures the short-lived JWTs issued for sessions. */
export interface AccessTokenOptions {
	/**
	 * The key access tokens are signed and verified with. Changing it rejects
	 * the current access tokens, which clients recover from by refreshing.
	 */
	key: JwtKey;
	/**
	 * How long an access token stays valid. It can't be revoked before that,
	 * so keep it short.
	 *
	 * @defaultValue {@link TimeSpan} of 5 minutes (`new TimeSpan(5, "m")`)
	 */
	expiresIn?: TimeSpan;
	/** Stored in the `iss` claim, and required to match when verifying. */
	issuer?: string;
	/** Stored in the `aud` claim, and required to match when verifying. */
	audience?: string;
}

/** Converts sessions to access tokens and back. */
export class AccessTokens {
	private readonly jwt: Jwt;
	private readonly expiresIn: TimeSpan;
	private readonly issuer: string | undefined;
	private readonly audience: string | undefined;

	constructor(options: AccessTokenOptions & { expiresIn: TimeSpan }) {
		this.jwt = new Jwt(options.key);
		this.expiresIn = options.expiresIn;
		this.issuer = options.issuer;
		this.audience = options.audience;
	}

	/**
	 * @param session - The session to put in the token.
	 * @param sessionExpiresAt - When the session expires, in milliseconds. The token never outlives it.
	 */
	create(session: NyxSession, sessionExpiresAt: number): Promise<string> {
		const now = Date.now();
		return this.jwt.sign({
			iss: this.issuer,
			aud: this.audience,
			sub: session.user.id,
			sid: session.id,
			iat: Math.floor(now / 1000),
			exp: Math.floor(Math.min(now + this.expiresIn.milliseconds(), sessionExpiresAt) / 1000),
			session,
		});
	}

	/** @throws {NyxError} With the code `JWT_ERROR` if the token is invalid. */
	async verify<SessionAttrs extends object, UserAttrs extends object>(token: string): Promise<AccessTokenSession<SessionAttrs, UserAttrs>> {
		const { sub, sid, session } = await this.jwt.verify(token, { issuer: this.issuer, audience: this.audience });

		// The key may also sign other kinds of tokens
		if (!isRecord(session) || !isRecord(session.user) || typeof sid !== "string" || typeof sub !== "string") {
			throw jwtError("not an access token");
		}
		const createdAt = parseDate(session.createdAt);
		const lastVerifiedAt = parseDate(session.lastVerifiedAt);
		if (session.id !== sid || session.user.id !== sub || !createdAt || !lastVerifiedAt) {
			throw jwtError("not an access token");
		}

		// The attributes were typed when the token was signed, which the signature proves
		return { ...session, createdAt, lastVerifiedAt } as AccessTokenSession<SessionAttrs, UserAttrs>;
	}
}

function parseDate(value: unknown): Date | null {
	if (typeof value !== "string") return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}
