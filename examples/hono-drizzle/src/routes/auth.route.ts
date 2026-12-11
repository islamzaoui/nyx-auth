import { type AuthSession, nyx } from "@/lib/auth/nyx";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { findUserByUsername, listUserSessions } from "@/lib/db/users";
import { baseFactory } from "@/lib/factory";
import { fail, internalError, ok } from "@/lib/response";
import { getSessionMeta, toAuthSession } from "@/lib/utils";
import { requireAuth } from "@/middlewares/require-auth.mw";
import { validate } from "@/middlewares/validator.mw";
import { credentialsSchema } from "@/schemas";

export const authRoute = baseFactory
	.createApp()
	.post("/signup", validate("json", credentialsSchema), async (c) => {
		const { username, password } = c.req.valid("json");

		if (await findUserByUsername(username)) {
			return fail(c, 409, "USERNAME_TAKEN", "Username is already taken");
		}

		const passwordHash = await hashPassword(password);
		const user = await nyx.user.create({ username, passwordHash });
		if (user instanceof Error) return internalError(c, "create user", user);

		const result = await nyx.session.create(user.id, getSessionMeta(c));
		if (result instanceof Error) return internalError(c, "create session", result);

		return ok(c, "Signed up successfully", { session: toAuthSession(result.value, user), token: result.token }, 201);
	})
	.post("/signin", validate("json", credentialsSchema), async (c) => {
		const { username, password } = c.req.valid("json");

		const user = await findUserByUsername(username);
		const validPassword = await verifyPassword(password, user?.passwordHash);
		if (!user || !validPassword) {
			return fail(c, 401, "INVALID_CREDENTIALS", "Invalid username or password");
		}

		const result = await nyx.session.create(user.id, getSessionMeta(c));
		if (result instanceof Error) return internalError(c, "create session", result);

		const publicUser = await nyx.user.get(user.id);
		if (!publicUser || publicUser instanceof Error) return internalError(c, "fetch user", publicUser);

		return ok(c, "Signed in successfully", { session: toAuthSession(result.value, publicUser), token: result.token });
	})
	.get("/sessions", requireAuth, async (c) => {
		const current = c.get("session");
		const sessions = (await listUserSessions(current.user.id)).map((s): AuthSession & { current: boolean } => ({
			...s,
			user: current.user,
			current: s.id === current.id,
		}));
		return ok(c, "Sessions retrieved successfully", { sessions });
	})
	.delete("/sessions", requireAuth, async (c) => {
		const result = await nyx.session.invalidateAll(c.get("session").user.id);
		if (result instanceof Error) return internalError(c, "invalidate sessions", result);
		return ok(c, "All sessions revoked");
	})
	.get("/sessions/current", requireAuth, (c) => {
		return ok(c, "Current session retrieved successfully", { session: c.get("session") });
	})
	.post("/logout", requireAuth, async (c) => {
		const result = await nyx.session.invalidate(c.get("session").id);
		if (result instanceof Error) return internalError(c, "invalidate session", result);
		return ok(c, "Logged out successfully");
	});
