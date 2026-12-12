import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { SESSION_TIMEOUT } from "@/lib/auth/nyx";

export const SESSION_COOKIE = "session";

/**
 * Stores the session token in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` on HTTPS.
 * Call it again whenever the session is refreshed to push the expiry back.
 */
export function setSessionCookie(c: Context, token: string) {
	setCookie(c, SESSION_COOKIE, token, {
		httpOnly: true,
		secure: new URL(c.req.url).protocol === "https:",
		sameSite: "Lax",
		path: "/",
		maxAge: SESSION_TIMEOUT.seconds(),
	});
}

export function clearSessionCookie(c: Context) {
	deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

export function readSessionCookie(c: Context): string | undefined {
	return getCookie(c, SESSION_COOKIE);
}

/**
 * CSRF protection for cookie sessions: a state-changing request must come from
 * the same origin as the API. `SameSite=Lax` already blocks most cross-site
 * POSTs, this check also covers same-site subdomains and old browsers.
 *
 * Compares the full origin, including the scheme, so `http://` cannot match an
 * `https://` API.
 */
export function isSameOrigin(c: Context): boolean {
	const origin = c.req.header("Origin");
	if (!origin) return false;
	try {
		return new URL(origin).origin === new URL(c.req.url).origin;
	} catch {
		return false;
	}
}
