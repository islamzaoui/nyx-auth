import { nyx } from "@/lib/auth/nyx";
import { clearSessionCookie, isSameOrigin, readSessionCookie, setSessionCookie } from "@/lib/cookie";
import { baseFactory } from "@/lib/factory";
import { fail } from "@/lib/response";
import { toAuthSession } from "@/lib/utils";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Resolves the session into `c.var.session` (or `null`).
 *
 * Two ways to authenticate are supported:
 * - `Authorization: Bearer <token>`, for API clients. Not sent by browsers on
 *   their own, so it needs no CSRF check.
 * - the `session` cookie, for browsers. Because browsers attach it
 *   automatically, state-changing requests must pass an Origin check.
 */
export const auth = baseFactory.createMiddleware(async (c, next) => {
	c.set("session", null);

	// The auth scheme is case-insensitive (RFC 9110); the token itself is not.
	const bearer = c.req.header("Authorization")?.match(/^bearer (.+)$/i)?.[1];
	const cookie = bearer ? undefined : readSessionCookie(c);
	const token = bearer ?? cookie;
	if (!token) {
		return next();
	}

	if (cookie && !SAFE_METHODS.has(c.req.method) && !isSameOrigin(c)) {
		return fail(c, 403, "CSRF_REJECTED", "Cross-origin request rejected");
	}

	const result = await nyx.session.validateToken(token);
	if (result) {
		c.set("session", toAuthSession(result.session, result.user));
		// The session was just refreshed, so extend the cookie as well.
		if (cookie && result.fresh) {
			setSessionCookie(c, cookie);
		}
	} else if (cookie) {
		// The cookie holds an invalid or expired token, so drop it.
		clearSessionCookie(c);
	}

	return next();
});
