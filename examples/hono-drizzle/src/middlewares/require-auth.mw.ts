import { createMiddleware } from "hono/factory";
import type { AuthSession } from "@/lib/auth/nyx";
import { fail } from "@/lib/response";

/** Rejects unauthenticated requests and narrows `c.var.session` to a non-null session. Must run after `auth`. */
export const requireAuth = createMiddleware<{ Variables: { session: AuthSession } }>(async (c, next) => {
	if (!c.get("session")) {
		return fail(c, 401, "UNAUTHORIZED", "Authentication required");
	}
	return next();
});
