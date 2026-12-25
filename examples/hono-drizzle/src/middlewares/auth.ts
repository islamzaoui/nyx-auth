import { deleteCookie, getCookie } from "hono/cookie";
import { defineMiddleware } from "hono/handler";
import type { Session, User } from "@/lib/nyx";
import { nyx } from "@/lib/nyx";

export const SESSION_COOKIE = "session";

interface Env {
	Variables: {
		user: User | null;
		session: Session | null;
	};
}

export const auth = defineMiddleware<Env>(async (c, next) => {
	c.set("user", null);
	c.set("session", null);

	const token = getCookie(c, SESSION_COOKIE);
	if (!token) {
		return next();
	}

	const result = await nyx.session.validateToken(token);
	if (result instanceof Error) {
		console.error("Failed to validate session:", result);
		return c.json({ code: "INTERNAL_ERROR", message: "Something went wrong" }, 500);
	}

	if (result) {
		c.set("user", result.user);
		c.set("session", result.session);
	} else {
		deleteCookie(c, SESSION_COOKIE, { path: "/" });
	}

	return next();
});
