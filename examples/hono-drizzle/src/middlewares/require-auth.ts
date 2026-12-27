import { defineMiddleware } from "hono/handler";

import type { AccessSession } from "@/lib/nyx";

interface Env {
	Variables: {
		session: AccessSession;
	};
}

export const requireAuth = defineMiddleware<Env>(async (c, next) => {
	if (!c.var.session) {
		// The client should call `/auth/refresh` and try again
		c.header("WWW-Authenticate", "Bearer");
		return c.json({ code: "UNAUTHORIZED", message: "Authentication required" }, 401);
	}

	return next();
});
