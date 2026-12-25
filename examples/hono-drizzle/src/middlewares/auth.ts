import { deleteCookie, getCookie } from "hono/cookie";
import { defineMiddleware } from "hono/handler";
import type { Session } from "@/lib/nyx";
import { nyx } from "@/lib/nyx";

export const SESSION_COOKIE = "session";

interface Env {
	Variables: {
		session: Session | null;
	};
}

export const auth = defineMiddleware<Env>(async (c, next) => {
	c.set("session", null);

	const token = getCookie(c, SESSION_COOKIE);
	if (!token) {
		return next();
	}

	const session = await nyx.session.validateToken(token);
	if (session) {
		c.set("session", session);
	} else {
		deleteCookie(c, SESSION_COOKIE, { path: "/" });
	}

	return next();
});
