import { getConnInfo } from "@hono/bun";
import type { Env } from "hono";
import { rateLimiter } from "hono-rate-limiter";

// Password hashing is slow, so every endpoint that does it is limited. Hits are
// kept in memory: pass a shared `store` if your app runs on more than one server.

const message = { code: "RATE_LIMITED", message: "Too many attempts, try again later" };

/** Per account, against guessing passwords. Must run after the body is validated. */
export const signInRateLimit = rateLimiter<Env, string, { out: { json: { email: string } } }>({
	windowMs: 5 * 60 * 1000,
	limit: 5,
	message,
	keyGenerator: (c) => c.req.valid("json").email,
});

/** Per IP address, against exhausting the server. Kept loose, as users can share one. */
export const signUpRateLimit = rateLimiter({
	windowMs: 60 * 1000,
	limit: 100,
	message,
	keyGenerator: (c) => getConnInfo(c).remote.address ?? "unknown",
});
