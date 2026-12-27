import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

import { SESSION_TIMEOUT } from "@/lib/nyx";

const REFRESH_COOKIE = "refresh_token";

// Only sent to the auth routes, as the others use the access token
const PATH = "/auth";

export function getRefreshCookie(c: Context) {
	return getCookie(c, REFRESH_COOKIE);
}

export function setRefreshCookie(c: Context, token: string) {
	setCookie(c, REFRESH_COOKIE, token, {
		httpOnly: true,
		secure: true,
		sameSite: "Lax",
		path: PATH,
		maxAge: SESSION_TIMEOUT.seconds(),
	});
}

export function deleteRefreshCookie(c: Context) {
	deleteCookie(c, REFRESH_COOKIE, { path: PATH });
}
