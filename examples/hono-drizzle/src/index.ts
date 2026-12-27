import { getConnInfo } from "@hono/bun";
import { NyxError } from "@nyx-auth/core";
import type { Context } from "hono";
import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";

import { nyx } from "@/lib/nyx";
import { hashPassword, verifyPassword } from "@/lib/password";
import { deleteRefreshCookie, getRefreshCookie, setRefreshCookie } from "@/lib/refresh-cookie";
import { loginSchema, registerSchema } from "@/lib/schema";
import { auth } from "@/middlewares/auth";
import { signInRateLimit, signUpRateLimit } from "@/middlewares/rate-limit";
import { requireAuth } from "@/middlewares/require-auth";
import { validator } from "@/middlewares/validator";

// Verified against when the email is unknown, so the response time of sign-in
// doesn't make it obvious. Sign-up still tells whether an email is taken.
const DUMMY_PASSWORD_HASH = await hashPassword(crypto.randomUUID());

const INTERNAL_ERROR = { code: "INTERNAL_ERROR", message: "Something went wrong" } as const;

/** Creates a session, whose refresh token goes in a cookie and access token in the response body. */
async function createSession(c: Context, userId: string) {
	const result = await nyx.session.create(userId, {
		ipAddress: getConnInfo(c).remote.address ?? "unknown",
		userAgent: c.req.header("user-agent") ?? "unknown",
	});

	const accessToken = await nyx.session.createAccessToken(result.value);

	setRefreshCookie(c, result.token);
	return { accessToken, session: result.value };
}

const app = new Hono()
	// Skips JSON requests, which browsers don't send to other origins without
	// permission through CORS. `SameSite` alone would allow the app's subdomains.
	.use(csrf())
	.post("/auth/sign-up", validator("json", registerSchema), signUpRateLimit, async (c) => {
		const { email, password } = c.req.valid("json");
		const emailTaken = { code: "EMAIL_TAKEN", message: "An account with this email already exists" } as const;

		if (await nyx.user.findUnique("email", email)) {
			return c.json(emailTaken, 409);
		}

		const passwordHash = await hashPassword(password);
		try {
			const user = await nyx.user.create({ email, passwordHash });
			return c.json(await createSession(c, user.id), 201);
		} catch (error) {
			// A concurrent sign-up took the email after the check above
			if (NyxError.is("USER_ALREADY_EXISTS", error)) {
				return c.json(emailTaken, 409);
			}
			throw error;
		}
	})
	.post("/auth/sign-in", validator("json", loginSchema), signInRateLimit, async (c) => {
		const { email, password } = c.req.valid("json");

		// `raw` includes the password hash, which must not leave this handler
		const account = await nyx.user.raw.findUnique("email", email);
		const validPassword = await verifyPassword(password, account?.passwordHash ?? DUMMY_PASSWORD_HASH);
		if (!account || !validPassword) {
			return c.json({ code: "INVALID_CREDENTIALS", message: "Invalid email or password" }, 401);
		}

		return c.json(await createSession(c, account.id), 200);
	})
	.post("/auth/refresh", async (c) => {
		const token = getRefreshCookie(c);
		const refreshed = token ? await nyx.session.refresh(token) : null;
		if (!token || !refreshed) {
			deleteRefreshCookie(c);
			return c.json({ code: "INVALID_REFRESH_TOKEN", message: "Sign in again" }, 401);
		}

		// Extends the cookie's expiration along with the session's
		setRefreshCookie(c, token);
		return c.json(refreshed, 200);
	})
	.post("/auth/sign-out", async (c) => {
		// With the refresh token, as the access token may have expired. Access tokens
		// already issued work until they expire, so the client must discard its own.
		const token = getRefreshCookie(c);
		const session = token ? await nyx.session.validateToken(token) : null;
		if (session) {
			await nyx.session.invalidate(session.id);
		}

		deleteRefreshCookie(c);
		return c.body(null, 204);
	})
	.get("/auth/session", auth, requireAuth, (c) => c.json({ session: c.var.session }, 200));

app.onError((error, c) => {
	// Thrown by Hono itself, e.g. a 400 for a malformed JSON body
	if (error instanceof HTTPException) {
		return error.getResponse();
	}

	console.error(error);
	return c.json(INTERNAL_ERROR, 500);
});

export default app;
