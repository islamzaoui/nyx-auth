import { nyx } from "@/lib/auth/nyx";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { baseFactory } from "@/lib/factory";
import { fail, ok } from "@/lib/response";
import { getSessionMeta, toAuthSession } from "@/lib/utils";
import { requireAuth } from "@/middlewares/require-auth.mw";
import { validate } from "@/middlewares/validator.mw";
import { credentialsSchema } from "@/schemas";

export const authRoute = baseFactory
	.createApp()
	.post("/signup", validate("json", credentialsSchema), async (c) => {
		const { username, password } = c.req.valid("json");

		const existing = await nyx.user.findUserByUniqueId("username", username);
		if (existing) {
			return fail(c, 409, "USERNAME_TAKEN", "Username is already taken");
		}

		const passwordHash = await hashPassword(password);
		const user = await nyx.user.create({ username, passwordHash });

		const result = await nyx.session.create(user.id, getSessionMeta(c));

		return ok(c, "Signed up successfully", { session: toAuthSession(result.value, user), token: result.token }, 201);
	})
	.post("/signin", validate("json", credentialsSchema), async (c) => {
		const { username, password } = c.req.valid("json");

		// The unmapped record includes the password hash, which `mapUserAttributes` hides from the rest of the app.
		const record = await nyx.user.raw.findUserByUniqueId("username", username);

		const validPassword = await verifyPassword(password, record?.attributes.passwordHash);
		if (!record || !validPassword) {
			return fail(c, 401, "INVALID_CREDENTIALS", "Invalid username or password");
		}

		const result = await nyx.session.create(record.id, getSessionMeta(c));

		const user = await nyx.user.get(record.id);
		if (!user) throw new Error(`User ${record.id} not found after sign in`);

		return ok(c, "Signed in successfully", { session: toAuthSession(result.value, user), token: result.token });
	})
	.get("/sessions", requireAuth, async (c) => {
		const current = c.get("session");
		const result = await nyx.session.listByUserId(current.user.id);

		const sessions = result.map((s) => ({
			id: s.id,
			ipAddress: s.ipAddress,
			userAgent: s.userAgent,
			createdAt: s.createdAt,
			lastVerifiedAt: s.lastVerifiedAt,
			current: s.id === current.id,
		}));
		return ok(c, "Sessions retrieved successfully", { sessions });
	})
	.get("/sessions/current", requireAuth, (c) => {
		return ok(c, "Current session retrieved successfully", { session: c.get("session") });
	})
	.delete("/sessions/all", requireAuth, async (c) => {
		await nyx.session.invalidateAll(c.get("session").user.id);
		return ok(c, "All sessions revoked");
	})
	.delete("/sessions/:id", requireAuth, async (c) => {
		const userId = c.get("session").user.id;
		const sessionId = c.req.param("id");

		// Only the user's own sessions can be revoked; anything else looks like it does not exist.
		const result = await nyx.session.invalidate(userId, sessionId);
		if (!result) return fail(c, 404, "SESSION_NOT_FOUND", "Session not found");
		return ok(c, "Session revoked");
	})
	.post("/logout", requireAuth, async (c) => {
		const { id, user } = c.get("session");
		await nyx.session.invalidate(user.id, id);
		return ok(c, "Logged out successfully");
	});
