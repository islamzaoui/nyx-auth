import { describe, expect, test } from "bun:test";
import { testClient } from "hono/testing";
import app from "@/index";

const client = testClient(app);

const PASSWORD = "password123";

let counter = 0;
const uniqueUsername = () => `user_${++counter}_${Date.now()}`;

// The response helpers erase body types, so narrow them explicitly.
const jsonOf = async <T>(res: { json(): Promise<unknown> }) => (await res.json()) as T;

const bearer = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

async function signup(username = uniqueUsername(), password = PASSWORD) {
	const res = await client.auth.signup.$post({ json: { username, password } });
	expect(res.status).toBe(201);
	const body = await jsonOf<{ token: string; session: { id: string; user: { id: string; username: string } } }>(res);
	return { username, token: body.token, user: body.session.user, session: body.session };
}

describe("index", () => {
	test("GET / returns a greeting", async () => {
		const res = await client.index.$get();
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ code: "OK", message: "Hello Hono!" });
	});

	test("unknown routes return a 404 envelope", async () => {
		const res = await app.request("/does-not-exist");
		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("signup", () => {
	test("creates a user and returns a session token without the password hash", async () => {
		const username = uniqueUsername();
		const res = await client.auth.signup.$post({ json: { username, password: PASSWORD } });

		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body).toMatchObject({ code: "OK", session: { user: { username } } });
		expect(body).not.toHaveProperty("user");
		expect(body).toHaveProperty("token");
		expect(JSON.stringify(body)).not.toContain("passwordHash");
	});

	test("returns 409 to one of two concurrent signups for the same username", async () => {
		const username = uniqueUsername();
		const responses = await Promise.all([
			client.auth.signup.$post({ json: { username, password: PASSWORD } }),
			client.auth.signup.$post({ json: { username, password: PASSWORD } }),
		]);

		expect(responses.map((res) => res.status).sort()).toEqual([201, 409]);
	});

	test("returns 409 for a duplicate username", async () => {
		const { username } = await signup();
		const res = await client.auth.signup.$post({ json: { username, password: PASSWORD } });

		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ code: "USERNAME_TAKEN" });
	});

	test.each([
		["too short username", { username: "ab", password: PASSWORD }],
		["too long username", { username: "a".repeat(33), password: PASSWORD }],
		["invalid username characters", { username: "bad name!", password: PASSWORD }],
		["short password", { username: "valid_user", password: "short" }],
		["too long password", { username: "valid_user", password: "a".repeat(257) }],
	])("rejects %s", async (_name, json) => {
		const res = await client.auth.signup.$post({ json });
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
	});

	test("rejects an empty body", async () => {
		const res = await app.request("/auth/signup", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(res.status).toBe(400);
	});
});

describe("signin", () => {
	test("returns a token on valid credentials", async () => {
		const { username } = await signup();
		const res = await client.auth.signin.$post({ json: { username, password: PASSWORD } });

		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ code: "OK", session: { user: { username } } });
		expect(body).not.toHaveProperty("user");
	});

	test("rejects a wrong password", async () => {
		const { username } = await signup();
		const res = await client.auth.signin.$post({ json: { username, password: "wrong-password" } });

		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: "INVALID_CREDENTIALS" });
	});

	test("rejects an unknown username", async () => {
		const res = await client.auth.signin.$post({ json: { username: uniqueUsername(), password: PASSWORD } });

		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: "INVALID_CREDENTIALS" });
	});
});

describe("sessions", () => {
	test("GET /auth/sessions/current requires authentication", async () => {
		const res = await client.auth.sessions.current.$get();
		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: "UNAUTHORIZED" });
	});

	test("rejects an invalid token", async () => {
		const res = await client.auth.sessions.current.$get({}, bearer("invalid-token"));
		expect(res.status).toBe(401);
	});

	test("returns the current session for a valid token", async () => {
		const { username, token, session } = await signup();
		const res = await client.auth.sessions.current.$get({}, bearer(token));

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ code: "OK", session: { id: session.id, user: { username } } });
	});

	test("lists all sessions and flags the current one", async () => {
		const { username, token, session } = await signup();
		const other = await client.auth.signin.$post({ json: { username, password: PASSWORD } });
		expect(other.status).toBe(200);

		const res = await client.auth.sessions.$get({}, bearer(token));
		expect(res.status).toBe(200);
		const { sessions } = await jsonOf<{ sessions: { id: string; current: boolean }[] }>(res);

		expect(sessions).toHaveLength(2);
		expect(sessions.filter((s) => s.current).map((s) => s.id)).toEqual([session.id]);
	});

	test("DELETE /auth/sessions/all revokes every session", async () => {
		const { username, token } = await signup();
		const other = await client.auth.signin.$post({ json: { username, password: PASSWORD } });
		const otherToken = (await jsonOf<{ token: string }>(other)).token;

		const res = await client.auth.sessions.all.$delete({}, bearer(token));
		expect(res.status).toBe(200);

		expect((await client.auth.sessions.current.$get({}, bearer(token))).status).toBe(401);
		expect((await client.auth.sessions.current.$get({}, bearer(otherToken))).status).toBe(401);
	});

	test("DELETE /auth/sessions/:id revokes only the selected session", async () => {
		const { username, token } = await signup();
		const other = await client.auth.signin.$post({ json: { username, password: PASSWORD } });
		const otherBody = await jsonOf<{ token: string; session: { id: string } }>(other);

		const res = await client.auth.sessions[":id"].$delete({ param: { id: otherBody.session.id } }, bearer(token));
		expect(res.status).toBe(200);

		expect((await client.auth.sessions.current.$get({}, bearer(token))).status).toBe(200);
		expect((await client.auth.sessions.current.$get({}, bearer(otherBody.token))).status).toBe(401);
	});

	test("DELETE /auth/sessions/:id returns 404 for a session that belongs to another user", async () => {
		const { token } = await signup();
		const victim = await signup();

		const res = await client.auth.sessions[":id"].$delete({ param: { id: victim.session.id } }, bearer(token));
		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({ code: "SESSION_NOT_FOUND" });

		expect((await client.auth.sessions.current.$get({}, bearer(victim.token))).status).toBe(200);
	});

	test("DELETE /auth/sessions/:id requires authentication", async () => {
		const { session } = await signup();
		const res = await client.auth.sessions[":id"].$delete({ param: { id: session.id } });
		expect(res.status).toBe(401);
	});
});

describe("logout", () => {
	test("requires authentication", async () => {
		const res = await client.auth.logout.$post();
		expect(res.status).toBe(401);
	});

	test("invalidates only the current session", async () => {
		const { username, token } = await signup();
		const other = await client.auth.signin.$post({ json: { username, password: PASSWORD } });
		const otherToken = (await jsonOf<{ token: string }>(other)).token;

		const res = await client.auth.logout.$post({}, bearer(token));
		expect(res.status).toBe(200);

		expect((await client.auth.sessions.current.$get({}, bearer(token))).status).toBe(401);
		expect((await client.auth.sessions.current.$get({}, bearer(otherToken))).status).toBe(200);
	});
});

describe("usernames", () => {
	test("are case-insensitive", async () => {
		const username = uniqueUsername();
		await signup(username);

		const duplicate = await client.auth.signup.$post({ json: { username: username.toUpperCase(), password: PASSWORD } });
		expect(duplicate.status).toBe(409);

		const res = await client.auth.signin.$post({ json: { username: username.toUpperCase(), password: PASSWORD } });
		expect(res.status).toBe(200);
	});
});

describe("cookie sessions", () => {
	const ORIGIN = "http://localhost";
	const cookieOf = (res: Response) => res.headers.get("set-cookie")?.split(";")[0] ?? "";

	async function signupWithCookie() {
		const username = uniqueUsername();
		const res = await app.request("/auth/signup", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ username, password: PASSWORD }),
		});
		expect(res.status).toBe(201);
		return { username, cookie: cookieOf(res), setCookie: res.headers.get("set-cookie") ?? "" };
	}

	test("signup sets an HttpOnly, SameSite=Lax session cookie", async () => {
		const { cookie, setCookie } = await signupWithCookie();
		expect(cookie).toStartWith("session=");
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("SameSite=Lax");
		expect(setCookie).toContain("Path=/");
	});

	test("the cookie authenticates safe requests", async () => {
		const { cookie } = await signupWithCookie();
		const res = await app.request("/auth/sessions/current", { headers: { Cookie: cookie } });
		expect(res.status).toBe(200);
	});

	test("rejects state-changing requests without a same-origin Origin header", async () => {
		const { cookie } = await signupWithCookie();

		const missing = await app.request("/auth/logout", { method: "POST", headers: { Cookie: cookie } });
		expect(missing.status).toBe(403);
		expect(await missing.json()).toMatchObject({ code: "CSRF_REJECTED" });

		const foreign = await app.request("/auth/logout", { method: "POST", headers: { Cookie: cookie, Origin: "https://evil.example" } });
		expect(foreign.status).toBe(403);
	});

	test("logout with a same-origin Origin invalidates the session and clears the cookie", async () => {
		const { cookie } = await signupWithCookie();

		const res = await app.request("/auth/logout", { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN } });
		expect(res.status).toBe(200);
		expect(res.headers.get("set-cookie")).toMatch(/session=;|Max-Age=0/);

		const after = await app.request("/auth/sessions/current", { headers: { Cookie: cookie } });
		expect(after.status).toBe(401);
	});

	test("bearer requests need no Origin header", async () => {
		const { token } = await signup();
		const res = await client.auth.logout.$post({}, bearer(token));
		expect(res.status).toBe(200);
	});
});

describe("change password", () => {
	test("requires authentication", async () => {
		const res = await client.auth.password.$post({ json: { currentPassword: PASSWORD, newPassword: "new-password-1" } });
		expect(res.status).toBe(401);
	});

	test("rejects a wrong current password", async () => {
		const { token } = await signup();
		const res = await client.auth.password.$post({ json: { currentPassword: "wrong-password", newPassword: "new-password-1" } }, bearer(token));
		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: "INVALID_CREDENTIALS" });
	});

	test("signs out every other device and keeps this one signed in", async () => {
		const { username, token } = await signup();
		const other = await client.auth.signin.$post({ json: { username, password: PASSWORD } });
		const otherToken = (await jsonOf<{ token: string }>(other)).token;

		const res = await client.auth.password.$post({ json: { currentPassword: PASSWORD, newPassword: "new-password-1" } }, bearer(token));
		expect(res.status).toBe(200);
		const { token: freshToken } = await jsonOf<{ token: string }>(res);

		expect((await client.auth.sessions.current.$get({}, bearer(token))).status).toBe(401);
		expect((await client.auth.sessions.current.$get({}, bearer(otherToken))).status).toBe(401);
		expect((await client.auth.sessions.current.$get({}, bearer(freshToken))).status).toBe(200);

		expect((await client.auth.signin.$post({ json: { username, password: PASSWORD } })).status).toBe(401);
		expect((await client.auth.signin.$post({ json: { username, password: "new-password-1" } })).status).toBe(200);
	});
});
