import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

import { SESSION_TIMEOUT } from "@/lib/nyx";

const SESSION_COOKIE = "session";

export function getSessionCookie(c: Context) {
	return getCookie(c, SESSION_COOKIE);
}

export function setSessionCookie(c: Context, token: string) {
	setCookie(c, SESSION_COOKIE, token, {
		httpOnly: true,
		secure: true,
		sameSite: "Lax",
		path: "/",
		maxAge: SESSION_TIMEOUT.seconds(),
	});
}

export function deleteSessionCookie(c: Context) {
	deleteCookie(c, SESSION_COOKIE, { path: "/" });
}
