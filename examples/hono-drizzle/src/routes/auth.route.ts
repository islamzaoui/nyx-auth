import { NyxError } from "@nyx-auth/core";
import { nyx } from "@/lib/auth/nyx";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { clearSessionCookie, setSessionCookie } from "@/lib/cookie";
import { baseFactory } from "@/lib/factory";
import { fail, ok } from "@/lib/response";
import { getSessionMeta, toAuthSession } from "@/lib/utils";
import { requireAuth } from "@/middlewares/require-auth.mw";
import { validate } from "@/middlewares/validator.mw";
import { changePasswordSchema, credentialsSchema } from "@/schemas";

export const authRoute = baseFactory
	.createApp()
	.post("/signup", validate("json", credentialsSchema), async (c) => {
		const { username, password } = c.req.valid("json");

		const passwordHash = await hashPassword(password);
		// Rely on the unique constraint rather than checking first: a check-then-insert
		// lets two concurrent signups for the same username race past the check.
		const user = await nyx.user.create({ username, passwordHash }).catch((error: unknown) => {
			if (error instanceof NyxError && error.code === "UNIQUE_VIOLATION") return null;
			throw error;
		});
		if (!user) {
			return fail(c, 409, "USERNAME_TAKEN", "Username is already taken");
		}

		const result = await nyx.session.create(user.id, getSessionMeta(c));
		setSessionCookie(c, result.token);

		return ok(c, "Signed up successfully", { session: toAuthSession(result.value, user), token: result.token }, 201);
	})
	.post("/signin", validate("json", credentialsSchema), async (c) => {
		const { username, password } = c.req.valid("json");

		// The unmapped record includes the password hash, which `mapUserAttributes` hides from the rest of the app.
		const record = await nyx.user.raw.getBy("username", username);

		const validPassword = await verifyPassword(password, record?.attributes.passwordHash);
		if (!record || !validPassword) {
			return fail(c, 401, "INVALID_CREDENTIALS", "Invalid username or password");
		}

		// Fetch the public user before creating the session, so a user deleted in
		// between fails the sign in without leaving an orphaned session behind.
		const user = await nyx.user.get(record.id);
		if (!user) {
			return fail(c, 401, "INVALID_CREDENTIALS", "Invalid username or password");
		}

		const result = await nyx.session.create(user.id, getSessionMeta(c));

		// The password may have changed while it was being verified. The session is
		// inserted before this re-read, so either the re-read sees the new hash, or a
		// password change still to come revokes this session, since it runs after the
		// insert. Both cases are caught by comparing the hash read here with the one verified.
		const current = await nyx.user.raw.get(user.id);
		if (current?.attributes.passwordHash !== record.attributes.passwordHash) {
			await nyx.session.invalidate(user.id, result.value.id);
			return fail(c, 401, "INVALID_CREDENTIALS", "Invalid username or password");
		}
		setSessionCookie(c, result.token);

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
	.post("/password", requireAuth, validate("json", changePasswordSchema), async (c) => {
		const { currentPassword, newPassword } = c.req.valid("json");
		const { id: sessionId, user } = c.get("session");

		const record = await nyx.user.raw.get(user.id);
		if (!record || !(await verifyPassword(currentPassword, record.attributes.passwordHash))) {
			return fail(c, 401, "INVALID_CREDENTIALS", "Current password is incorrect");
		}

		await nyx.user.updateAttributes(user.id, { passwordHash: await hashPassword(newPassword) });

		// A changed password signs out every other device. This one stays signed in,
		// but gets a new secret so a token that leaked before the change stops working.
		await nyx.session.invalidateAll(user.id, { except: sessionId });
		const result = await nyx.session.rotate(user.id, sessionId);
		if (!result) {
			// The password has already changed, so report that rather than a plain failure. A retry with the old password would fail.
			clearSessionCookie(c);
			return fail(c, 401, "UNAUTHORIZED", "Password changed, but this session has ended. Sign in again.");
		}
		setSessionCookie(c, result.token);

		return ok(c, "Password changed successfully", { session: toAuthSession(result.value, user), token: result.token });
	})
	.post("/logout", requireAuth, async (c) => {
		const { id, user } = c.get("session");
		await nyx.session.invalidate(user.id, id);
		clearSessionCookie(c);
		return ok(c, "Logged out successfully");
	});
