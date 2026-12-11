import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

export const SESSION_COOKIE = "session";

// Matches the default `session.inactivityTimeout` of nyx (10 days).
const MAX_AGE_SECONDS = 10 * 24 * 60 * 60;

/** Stores the session token in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` on HTTPS. */
export function setSessionCookie(c: Context, token: string) {
	setCookie(c, SESSION_COOKIE, token, {
		httpOnly: true,
		secure: new URL(c.req.url).protocol === "https:",
		sameSite: "Lax",
		path: "/",
		maxAge: MAX_AGE_SECONDS,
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
 */
export function isSameOrigin(c: Context): boolean {
	const origin = c.req.header("Origin");
	if (!origin) return false;
	try {
		return new URL(origin).host === new URL(c.req.url).host;
	} catch {
		return false;
	}
}
