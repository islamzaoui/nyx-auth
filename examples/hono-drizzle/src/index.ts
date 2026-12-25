import { getConnInfo } from "@hono/bun";
import { NyxError } from "@nyx-auth/core";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";

import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { nyx } from "@/lib/nyx";
import { loginSchema, registerSchema } from "@/lib/schema";
import { auth, SESSION_COOKIE } from "@/middlewares/auth";
import { requireAuth } from "@/middlewares/require-auth";
import { validator } from "@/middlewares/validator";

// Verified against when the email is unknown, so sign-in takes the same time
// whether or not the account exists.
const DUMMY_PASSWORD_HASH = await Bun.password.hash(crypto.randomUUID());

const INTERNAL_ERROR = { code: "INTERNAL_ERROR", message: "Something went wrong" } as const;

function findUserByEmail(email: string) {
	return db.select().from(users).where(eq(users.email, email)).get();
}

async function createSession(c: Context, userId: string) {
	const connInfo = getConnInfo(c);
	const result = await nyx.session.create(userId, {
		ipAddress: connInfo.remote.address ?? "unknown",
		userAgent: c.req.header("user-agent") ?? "unknown",
	});

	setCookie(c, SESSION_COOKIE, result.token, {
		httpOnly: true,
		secure: true,
		sameSite: "Lax",
		path: "/",
	});
	return result.value;
}

const app = new Hono()
	.post("/auth/sign-up", validator("json", registerSchema), async (c) => {
		const { email, password } = c.req.valid("json");
		const emailTaken = { code: "EMAIL_TAKEN", message: "An account with this email already exists" } as const;

		if (findUserByEmail(email)) {
			return c.json(emailTaken, 409);
		}

		const passwordHash = await Bun.password.hash(password);
		try {
			const user = await nyx.user.create({ email, passwordHash });
			const session = await createSession(c, user.id);

			return c.json({ user, session }, 201);
		} catch (error) {
			// A concurrent sign-up took the email after the check above
			if (NyxError.is("UNIQUE_VIOLATION", error)) {
				return c.json(emailTaken, 409);
			}
			throw error;
		}
	})
	.post("/auth/sign-in", validator("json", loginSchema), async (c) => {
		const { email, password } = c.req.valid("json");

		const account = findUserByEmail(email);
		const validPassword = await Bun.password.verify(password, account?.passwordHash ?? DUMMY_PASSWORD_HASH);
		if (!account || !validPassword) {
			return c.json({ code: "INVALID_CREDENTIALS", message: "Invalid email or password" }, 401);
		}

		const user = await nyx.user.get(account.id);
		if (!user) {
			console.error("User not found:", account.id);
			return c.json(INTERNAL_ERROR, 500);
		}

		const session = await createSession(c, user.id);

		return c.json({ user, session }, 200);
	})
	.post("/auth/sign-out", auth, async (c) => {
		if (c.var.session) {
			await nyx.session.invalidate(c.var.session.id);
		}

		deleteCookie(c, SESSION_COOKIE, { path: "/" });
		return c.body(null, 204);
	})
	.get("/auth/session", auth, requireAuth, (c) => c.json({ user: c.var.user, session: c.var.session }, 200));

app.onError((error, c) => {
	// Thrown by Hono itself, e.g. a 400 for a malformed JSON body
	if (error instanceof HTTPException) {
		return error.getResponse();
	}

	console.error(error);
	return c.json(INTERNAL_ERROR, 500);
});

export default app;
