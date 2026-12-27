import { expect, spyOn } from "bun:test";
import path from "node:path";

import { eq } from "drizzle-orm";
import { testClient } from "hono/testing";

// The app resolves its migrations folder from the working directory, so load it
// from the example root to let the tests run from anywhere in the monorepo.
const cwd = process.cwd();
process.chdir(path.join(import.meta.dir, ".."));
const { default: app } = await import("@/index");
export const { db } = await import("@/lib/db");
const { sessions, users } = await import("@/lib/db/schema");
export const { nyx } = await import("@/lib/nyx");
process.chdir(cwd);

export { sessions, users };

export const PASSWORD = "Passw0rd!";
const IP_ADDRESS = "203.0.113.7";
const USER_AGENT = "nyx-test";
export const DAY_MS = 24 * 60 * 60 * 1000;

export const ANY_STRING: unknown = expect.any(String);
export const INTERNAL_ERROR = { code: "INTERNAL_ERROR", message: "Something went wrong" };

// Stands in for the Bun server that `getConnInfo` reads the client address from
const server = { requestIP: () => ({ address: IP_ADDRESS, family: "IPv4", port: 1234 }) };

const client = testClient(app, server);

// The client only infers what route handlers return, not the responses that
// middlewares send (401, 422, ...), so widen them before asserting.
interface TestResponse {
	status: number;
	headers: Headers;
	json(): Promise<unknown>;
}

function withHeaders(cookie?: string, secFetchSite: string | null = "same-origin") {
	return { headers: { "user-agent": USER_AGENT, ...(cookie && { cookie }), ...(secFetchSite && { "sec-fetch-site": secFetchSite }) } };
}

export function postRefresh(cookie?: string, secFetchSite?: string | null): Promise<TestResponse> {
	return client.auth.refresh.$post({}, withHeaders(cookie, secFetchSite));
}

export function postSignUp(json: { email: string; password: string; confirmPassword: string }): Promise<TestResponse> {
	return client.auth["sign-up"].$post({ json }, withHeaders());
}

export function postSignIn(json: { email: string; password: string }): Promise<TestResponse> {
	return client.auth["sign-in"].$post({ json }, withHeaders());
}

export function postSignOut(cookie?: string, secFetchSite?: string | null): Promise<TestResponse> {
	return client.auth["sign-out"].$post({}, withHeaders(cookie, secFetchSite));
}

export function getSession(authorization?: string): Promise<TestResponse> {
	return client.auth.session.$get({}, { headers: { ...(authorization && { authorization }) } });
}

export function uniqueEmail() {
	return `${crypto.randomUUID()}@example.com`;
}

export function setCookieHeader(res: TestResponse) {
	return res.headers.getSetCookie().find((header) => header.startsWith("refresh_token="));
}

/** The `name=value` pair a browser would send back. */
export function refreshCookie(res: TestResponse) {
	const pair = setCookieHeader(res)?.split(";")[0];
	if (!pair || pair === "refresh_token=") throw new Error("Expected a refresh cookie to be set");
	return pair;
}

export function expectCookieCleared(res: TestResponse) {
	const header = setCookieHeader(res);
	expect(header).toStartWith("refresh_token=;");
	expect(header).toContain("Max-Age=0");
	expect(header).toContain("Path=/auth");
}

/** The `Authorization` header for the access token in a response body. */
export async function bearer(res: TestResponse) {
	const body = await res.json();
	if (typeof body !== "object" || body === null || !("accessToken" in body)) throw new Error("Expected an access token");
	return `Bearer ${body.accessToken}`;
}

export function findUser(email: string) {
	return db.select().from(users).where(eq(users.email, email)).get();
}

export async function signUp() {
	const email = uniqueEmail();
	const res = await postSignUp({ email, password: PASSWORD, confirmPassword: PASSWORD });
	expect(res.status).toBe(201);
	const user = findUser(email);
	if (!user) throw new Error("Expected the user to be stored");
	return { email, userId: user.id, cookie: refreshCookie(res), authorization: await bearer(res) };
}

export function userSessions(userId: string) {
	return db.select().from(sessions).where(eq(sessions.userId, userId)).all();
}

/** The exact session body, so a leaked column such as `passwordHash` fails the test. */
export function sessionBody(email: string, userId: string) {
	return {
		session: {
			id: ANY_STRING,
			ipAddress: IP_ADDRESS,
			userAgent: USER_AGENT,
			createdAt: ANY_STRING,
			lastVerifiedAt: ANY_STRING,
			user: { id: userId, email, createdAt: ANY_STRING, updatedAt: ANY_STRING },
		},
	};
}

/** The exact body of the responses that give an access token. */
export function authBody(email: string, userId: string) {
	return { accessToken: ANY_STRING, ...sessionBody(email, userId) };
}

export function silenceConsoleError() {
	return spyOn(console, "error").mockImplementation(() => {});
}
