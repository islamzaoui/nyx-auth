import { defineMiddleware } from "hono/handler";

import type { Session } from "@/lib/nyx";

interface Env {
	Variables: {
		session: Session;
	};
}

export const requireAuth = defineMiddleware<Env>(async (c, next) => {
	if (!c.var.session) {
		return c.json({ code: "UNAUTHORIZED", message: "Authentication required" }, 401);
	}

	return next();
});
