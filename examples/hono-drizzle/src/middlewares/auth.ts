import { defineMiddleware } from "hono/handler";
import type { AccessSession } from "@/lib/nyx";
import { nyx } from "@/lib/nyx";

interface Env {
	Variables: {
		session: AccessSession | null;
	};
}

/** Reads the session from the access token in the `Authorization: Bearer <token>` header. */
export const auth = defineMiddleware<Env>(async (c, next) => {
	const accessToken = c.req.header("authorization")?.match(/^Bearer +(\S+)$/i)?.[1];
	c.set("session", accessToken ? await nyx.session.verifyAccessToken(accessToken) : null);

	return next();
});
