import { nyx } from "@/lib/auth/nyx";
import { baseFactory } from "@/lib/factory";
import { toAuthSession } from "@/lib/utils";

/** Resolves the `Authorization: Bearer <token>` header into `c.var.session` (or `null`). */
export const auth = baseFactory.createMiddleware(async (c, next) => {
	c.set("session", null);

	const token = c.req.header("Authorization")?.match(/^Bearer (.+)$/)?.[1];
	if (!token) {
		return next();
	}

	const result = await nyx.session.validateToken(token);
	if (result) {
		c.set("session", toAuthSession(result.session, result.user));
	}

	return next();
});
