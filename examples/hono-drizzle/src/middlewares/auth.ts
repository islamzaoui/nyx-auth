import { defineMiddleware } from "hono/handler";
import type { Session } from "@/lib/nyx";
import { nyx } from "@/lib/nyx";
import { deleteSessionCookie, getSessionCookie, setSessionCookie } from "@/lib/session-cookie";

interface Env {
	Variables: {
		session: Session | null;
	};
}

export const auth = defineMiddleware<Env>(async (c, next) => {
	c.set("session", null);

	const token = getSessionCookie(c);
	if (!token) {
		return next();
	}

	const session = await nyx.session.validateToken(token);
	if (session) {
		c.set("session", session);
		// Extends the cookie's expiration along with the session's
		setSessionCookie(c, token);
	} else {
		deleteSessionCookie(c);
	}

	return next();
});
