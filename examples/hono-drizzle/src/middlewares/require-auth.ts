import { defineMiddleware } from "hono/handler";

import type { Session, User } from "@/lib/nyx";

interface Env {
	Variables: {
		user: User;
		session: Session;
	};
}

export const requireAuth = defineMiddleware<Env>(async (c, next) => {
	if (!c.var.user || !c.var.session) {
		return c.json({ code: "UNAUTHORIZED", message: "Authentication required" }, 401);
	}

	return next();
});
