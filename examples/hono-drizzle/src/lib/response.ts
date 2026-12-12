import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export type ErrorCode =
	| "VALIDATION_ERROR"
	| "UNAUTHORIZED"
	| "CSRF_REJECTED"
	| "INVALID_CREDENTIALS"
	| "USERNAME_TAKEN"
	| "SESSION_NOT_FOUND"
	| "NOT_FOUND"
	| "INTERNAL_SERVER_ERROR";

export function ok<T extends object>(c: Context, message: string, data?: T, status: ContentfulStatusCode = 200) {
	return c.json({ code: "OK" as const, message, ...data }, status);
}

export function fail(c: Context, status: ContentfulStatusCode, code: ErrorCode, message: string, extra?: object) {
	return c.json({ code, message, ...extra }, status);
}

export function internalError(c: Parameters<typeof fail>[0], what: string, error: unknown) {
	console.error(`Failed to ${what}:`, error);
	return fail(c, 500, "INTERNAL_SERVER_ERROR", "Something went wrong");
}
