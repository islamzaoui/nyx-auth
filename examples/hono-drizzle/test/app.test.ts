import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";

import { NyxError } from "@nyx-auth/core";
import { eq } from "drizzle-orm";

import {
	ANY_STRING,
	authBody,
	bearer,
	DAY_MS,
	db,
	expectCookieCleared,
	findUser,
	getSession,
	INTERNAL_ERROR,
	nyx,
	PASSWORD,
	postRefresh,
	postSignIn,
	postSignOut,
	postSignUp,
	refreshCookie,
	sessionBody,
	sessions,
	setCookieHeader,
	signUp,
	silenceConsoleError,
	uniqueEmail,
	userSessions,
	users,
} from "./helpers";

afterEach(() => {
	mock.restore();
	setSystemTime();
});

describe("POST /auth/sign-up", () => {
	test("creates the user and returns its session", async () => {
		const email = uniqueEmail();
		const res = await postSignUp({ email, password: PASSWORD, confirmPassword: PASSWORD });

		expect(res.status).toBe(201);
		const user = findUser(email);
		expect(await res.json()).toEqual(authBody(email, user?.id ?? ""));
	});

	test("stores a hash of the password", async () => {
		const { email } = await signUp();

		const hash = findUser(email)?.passwordHash ?? "";
		expect(hash).not.toContain(PASSWORD);
		expect(await Bun.password.verify(PASSWORD, hash)).toBe(true);
	});

	test("sets a hardened cookie that authenticates the user", async () => {
		const email = uniqueEmail();
		const res = await postSignUp({ email, password: PASSWORD, confirmPassword: PASSWORD });

		const header = setCookieHeader(res);
		expect(header).toContain("HttpOnly");
		expect(header).toContain("Secure");
		expect(header).toContain("SameSite=Lax");
		expect(header).toContain("Path=/auth");
		expect(header).toContain(`Max-Age=${(10 * DAY_MS) / 1000}`);
		expect((await postRefresh(refreshCookie(res))).status).toBe(200);
	});

	test("rejects an email that is already taken", async () => {
		const { email } = await signUp();
		const res = await postSignUp({
			email,
			password: PASSWORD,
			confirmPassword: PASSWORD,
		});

		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({
			code: "EMAIL_TAKEN",
			message: "An account with this email already exists",
		});
		expect(setCookieHeader(res)).toBeUndefined();
	});

	test("lets only one of two concurrent sign-ups take the email", async () => {
		const body = { email: uniqueEmail(), password: PASSWORD, confirmPassword: PASSWORD };
		const responses = await Promise.all([postSignUp(body), postSignUp(body)]);

		expect(responses.map((res) => res.status).toSorted((a, b) => a - b)).toEqual([201, 409]);
	});

	test.each([
		["a missing email", { email: undefined }, "email"],
		["an invalid email", { email: "not-an-email" }, "email"],
		["an uppercase email", { email: "Someone@example.com" }, "email"],
		["an email over 100 characters", { email: `${"a".repeat(60)}@${"b".repeat(50)}.com` }, "email"],
		["a missing password", { password: undefined }, "password"],
		["a password under 8 characters", { password: "Passw0!" }, "password"],
		["a password over 100 characters", { password: "a".repeat(101) }, "password"],
		["a password with non-ASCII characters", { password: "pässwörter" }, "password"],
		["a password starting with a space", { password: " password" }, "password"],
		["a password ending with a space", { password: "password " }, "password"],
		["a missing confirmation", { confirmPassword: undefined }, "confirmPassword"],
		["a mismatched confirmation", { confirmPassword: "Different0!" }, "confirmPassword"],
	])("rejects %s", async (_name, override, field) => {
		// Follow the overridden password, so only the rule under test is broken
		const password = "password" in override ? override.password : PASSWORD;
		const payload = { email: uniqueEmail(), password, confirmPassword: password ?? PASSWORD, ...override };
		// @ts-expect-error -- some of the payloads miss a required field
		const res = await postSignUp(payload);

		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			code: "VALIDATION_ERROR",
			message: "Invalid request payload",
			issues: { [field]: [ANY_STRING] },
		});
	});

	test("accepts a passphrase of exactly 100 characters", async () => {
		const password = `${"word ".repeat(19)}words`;
		const res = await postSignUp({ email: uniqueEmail(), password, confirmPassword: password });

		expect(res.status).toBe(201);
	});

	test("returns 500 when the user cannot be created", async () => {
		const consoleError = silenceConsoleError();
		spyOn(nyx.user, "create").mockRejectedValue(new NyxError({ code: "ADAPTER_ERROR" }));
		const res = await postSignUp({
			email: uniqueEmail(),
			password: PASSWORD,
			confirmPassword: PASSWORD,
		});

		expect(res.status).toBe(500);
		expect(await res.json()).toEqual(INTERNAL_ERROR);
		expect(consoleError).toHaveBeenCalled();
	});
});

describe("POST /auth/sign-in", () => {
	test("returns a new session with its user", async () => {
		const { email, userId, cookie } = await signUp();
		const res = await postSignIn({ email, password: PASSWORD });

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(authBody(email, userId));
		expect(refreshCookie(res)).not.toBe(cookie);
		expect(userSessions(userId)).toHaveLength(2);
	});

	test("limits the attempts per account, even with the right password", async () => {
		const { email } = await signUp();
		for (let i = 0; i < 5; i++) {
			expect((await postSignIn({ email, password: "wrong-password" })).status).toBe(401);
		}
		const res = await postSignIn({ email, password: PASSWORD });

		expect(res.status).toBe(429);
		expect(await res.json()).toEqual({ code: "RATE_LIMITED", message: "Too many attempts, try again later" });
		expect(res.headers.has("Retry-After")).toBe(true);
		// Other accounts are not affected
		const other = await signUp();
		expect((await postSignIn({ email: other.email, password: PASSWORD })).status).toBe(200);
	});

	test("answers a wrong password and an unknown email identically", async () => {
		const { email, userId } = await signUp();
		const wrongPassword = await postSignIn({ email, password: "Wrong-passw0rd!" });
		const unknownEmail = await postSignIn({ email: uniqueEmail(), password: PASSWORD });

		expect([wrongPassword.status, unknownEmail.status]).toEqual([401, 401]);
		const body: unknown = await wrongPassword.json();
		expect(body).toEqual({ code: "INVALID_CREDENTIALS", message: "Invalid email or password" });
		expect(await unknownEmail.json()).toEqual(body);
		expect(setCookieHeader(wrongPassword)).toBeUndefined();
		expect(setCookieHeader(unknownEmail)).toBeUndefined();
		// Only the one from signing up
		expect(userSessions(userId)).toHaveLength(1);
	});

	test("rejects an invalid payload", async () => {
		// @ts-expect-error -- the password is missing on purpose
		const res = await postSignIn({ email: "not-an-email" });

		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			code: "VALIDATION_ERROR",
			message: "Invalid request payload",
			issues: { email: ["Invalid email address"], password: ["Password is required"] },
		});
	});

	test("returns 500 without a cookie when the session cannot be created", async () => {
		const { email } = await signUp();
		const consoleError = silenceConsoleError();
		spyOn(nyx.session, "create").mockRejectedValue(new NyxError({ code: "ADAPTER_ERROR" }));
		const res = await postSignIn({ email, password: PASSWORD });

		expect(res.status).toBe(500);
		expect(await res.json()).toEqual(INTERNAL_ERROR);
		expect(setCookieHeader(res)).toBeUndefined();
		expect(consoleError).toHaveBeenCalled();
	});
});

describe("GET /auth/session", () => {
	const UNAUTHORIZED = { code: "UNAUTHORIZED", message: "Authentication required" };

	test("returns the session in the access token, without the database", async () => {
		const { email, userId, authorization } = await signUp();
		const validateToken = spyOn(nyx.session, "validateToken");
		const res = await getSession(authorization);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(sessionBody(email, userId));
		expect(validateToken).not.toHaveBeenCalled();
	});

	test("rejects a missing or invalid access token", async () => {
		const { cookie, authorization } = await signUp();
		const refreshToken = cookie.split("=")[1];

		for (const invalid of [undefined, "Bearer", "Bearer invalid", `Bearer ${refreshToken}`, authorization.replace("Bearer", "Basic")]) {
			const res = await getSession(invalid);
			expect(res.status).toBe(401);
			expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
			expect(await res.json()).toEqual(UNAUTHORIZED);
		}
	});

	test("rejects an expired access token until it is refreshed", async () => {
		const { cookie, authorization } = await signUp();
		setSystemTime(Date.now() + 5 * 60 * 1000);

		expect((await getSession(authorization)).status).toBe(401);
		expect((await getSession(await bearer(await postRefresh(cookie)))).status).toBe(200);
	});
});

describe("POST /auth/refresh", () => {
	const INVALID_REFRESH_TOKEN = { code: "INVALID_REFRESH_TOKEN", message: "Sign in again" };

	test("returns an access token and the session", async () => {
		const { email, userId, cookie } = await signUp();
		const res = await postRefresh(cookie);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(authBody(email, userId));
	});

	test("renews the cookie", async () => {
		const { cookie } = await signUp();
		const res = await postRefresh(cookie);

		expect(refreshCookie(res)).toBe(cookie);
		expect(setCookieHeader(res)).toContain(`Max-Age=${(10 * DAY_MS) / 1000}`);
	});

	test("rejects a request without a cookie", async () => {
		const res = await postRefresh();

		expect(res.status).toBe(401);
		expect(await res.json()).toEqual(INVALID_REFRESH_TOKEN);
	});

	test("rejects a malformed token and clears the cookie", async () => {
		const res = await postRefresh("refresh_token=invalid-token");

		expect(res.status).toBe(401);
		expect(await res.json()).toEqual(INVALID_REFRESH_TOKEN);
		expectCookieCleared(res);
	});

	test("rejects a session id paired with another session's secret", async () => {
		const [first, second] = await Promise.all([signUp(), signUp()]);
		const res = await postRefresh(`${first.cookie.split(".")[0]}.${second.cookie.split(".")[1]}`);

		expect(res.status).toBe(401);
		expectCookieCleared(res);
		// The real holder stays signed in
		expect((await postRefresh(first.cookie)).status).toBe(200);
	});

	test("rejects and deletes an expired session", async () => {
		const { userId, cookie } = await signUp();
		db.update(sessions)
			.set({ lastVerifiedAt: new Date(Date.now() - 11 * DAY_MS) })
			.where(eq(sessions.userId, userId))
			.run();
		const res = await postRefresh(cookie);

		expect(res.status).toBe(401);
		expectCookieCleared(res);
		expect(userSessions(userId)).toHaveLength(0);
	});

	test("returns 500 and keeps the cookie when refreshing fails", async () => {
		const { cookie } = await signUp();
		const consoleError = silenceConsoleError();
		spyOn(nyx.session, "refresh").mockRejectedValue(new NyxError({ code: "ADAPTER_ERROR" }));
		const res = await postRefresh(cookie);

		expect(res.status).toBe(500);
		expect(await res.json()).toEqual(INTERNAL_ERROR);
		expect(setCookieHeader(res)).toBeUndefined();
		expect(consoleError).toHaveBeenCalled();
	});
});

describe("POST /auth/sign-out", () => {
	test("invalidates the session and clears the cookie", async () => {
		const { userId, cookie } = await signUp();
		const res = await postSignOut(cookie);

		expect(res.status).toBe(204);
		expectCookieCleared(res);
		expect(userSessions(userId)).toHaveLength(0);
		expect((await postRefresh(cookie)).status).toBe(401);
	});

	test("leaves access tokens valid until they expire", async () => {
		const { cookie, authorization } = await signUp();
		await postSignOut(cookie);

		expect((await getSession(authorization)).status).toBe(200);
		setSystemTime(Date.now() + 5 * 60 * 1000);
		expect((await getSession(authorization)).status).toBe(401);
	});

	test("leaves the user's other sessions signed in", async () => {
		const { email, cookie } = await signUp();
		const other = refreshCookie(await postSignIn({ email, password: PASSWORD }));
		await postSignOut(cookie);

		expect((await postRefresh(cookie)).status).toBe(401);
		expect((await postRefresh(other)).status).toBe(200);
	});

	test("succeeds when already signed out", async () => {
		const res = await postSignOut();

		expect(res.status).toBe(204);
	});

	test("returns 500 and keeps the cookie when invalidation fails", async () => {
		const { cookie } = await signUp();
		const consoleError = silenceConsoleError();
		spyOn(nyx.session, "invalidate").mockRejectedValue(new NyxError({ code: "ADAPTER_ERROR" }));
		const res = await postSignOut(cookie);

		expect(res.status).toBe(500);
		expect(await res.json()).toEqual(INTERNAL_ERROR);
		expect(setCookieHeader(res)).toBeUndefined();
		expect(consoleError).toHaveBeenCalled();
	});
});

describe("CSRF protection", () => {
	test.each([["cross-site"], ["same-site"], ["none"], [null]])("rejects a POST with Sec-Fetch-Site: %s", async (secFetchSite) => {
		const { cookie } = await signUp();
		const res = await postSignOut(cookie, secFetchSite);

		expect(res.status).toBe(403);
		expect((await postRefresh(cookie)).status).toBe(200);
	});
});

test("deleting a user directly cascades to its sessions", async () => {
	const { userId } = await signUp();
	db.delete(users).where(eq(users.id, userId)).run();

	expect(userSessions(userId)).toHaveLength(0);
});
