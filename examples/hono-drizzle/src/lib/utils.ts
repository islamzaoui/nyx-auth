import type { Context } from "hono";
import type { AuthSession, Session, User } from "./auth/nyx";

export function getSessionMeta(c: Context) {
	const env = c.env;
	const ipAddress = env && "server" in env ? (env.server.requestIP(c.req.raw)?.address ?? "unknown") : "unknown";
	return { ipAddress, userAgent: c.req.header("user-agent") ?? "unknown" };
}

export function toAuthSession(session: Session, user: User): AuthSession {
	return {
		id: session.id,
		user,
		ipAddress: session.ipAddress,
		userAgent: session.userAgent,
		createdAt: session.createdAt,
		lastVerifiedAt: session.lastVerifiedAt,
	};
}
