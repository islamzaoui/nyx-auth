import { nyx } from "@/lib/auth/nyx";
import { baseFactory } from "@/lib/factory";
import { fail } from "@/lib/response";

/** Resolves the `Authorization: Bearer <token>` header into `c.var.session` (or `null`). */
export const auth = baseFactory.createMiddleware(async (c, next) => {
	c.set("session", null);

	const token = c.req.header("Authorization")?.match(/^Bearer (.+)$/)?.[1];
	if (!token) {
		return next();
	}

	const result = await nyx.session.validateToken(token);
	if (result instanceof Error) {
		console.error("Session validation error:", result);
		return fail(c, 500, "INTERNAL_SERVER_ERROR", "Something went wrong");
	}

	if (result) {
		c.set("session", {
			id: result.session.id,
			user: result.user,
			ipAddress: result.session.ipAddress,
			userAgent: result.session.userAgent,
			createdAt: result.session.createdAt,
			lastVerifiedAt: result.session.lastVerifiedAt,
		});
	}

	return next();
});
