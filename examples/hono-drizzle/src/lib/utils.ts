import type { Context } from "hono";
import { getConnInfo } from "hono/bun";

// getConnInfo needs a live Bun server (`c.env.server`), which is absent when
// requests go through `app.request` (e.g. tests).
export function getSessionMeta(c: Context) {
	const env = c.env;
	const ipAddress = env && "server" in env ? (getConnInfo(c).remote.address ?? "unknown") : "unknown";
	return { ipAddress, userAgent: c.req.header("user-agent") ?? "unknown" };
}
