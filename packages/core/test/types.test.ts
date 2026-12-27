import { describe, expectTypeOf, test } from "bun:test";

import type { Adapter, Attributes, InferAccessTokenSession, InferRawUser, InferSession, InferUser } from "../src";
import { Nyx } from "../src";
import type { Jsonify } from "../src/types";
import { MockAdapter } from "./utils/mock-adapter";

// These are checked by `bun check`: the functions are never called.

type SessionRow = { ipAddress: string; userAgent: string | null };
type SessionInput = { ipAddress: string; userAgent?: string | null };
type UserRow = { email: string; passwordHash: string; phone: string | null };
type UserInput = { email: string; passwordHash: string; phone?: string | null };

type TestAdapter = Adapter<Attributes<SessionRow, SessionInput>, Attributes<UserRow, UserInput>>;

/** A class adapter, whose attributes can only be inferred structurally. */
declare class ClassAdapter implements TestAdapter {
	insertSession: TestAdapter["insertSession"];
	updateSessionbyId: TestAdapter["updateSessionbyId"];
	deleteSessionById: TestAdapter["deleteSessionById"];
	deleteSessionsByUserId: TestAdapter["deleteSessionsByUserId"];
	deleteExpiredSessions: TestAdapter["deleteExpiredSessions"];
	insertUser: TestAdapter["insertUser"];
	findUserById: TestAdapter["findUserById"];
	findUserByUnique: TestAdapter["findUserByUnique"];
	updateUserbyId: TestAdapter["updateUserbyId"];
	deleteUserById: TestAdapter["deleteUserById"];
	findSessionWithUserById: TestAdapter["findSessionWithUserById"];
}

function createNyx(adapter: TestAdapter) {
	return new Nyx({
		adapter,
		session: {
			mapSessionAttributes: (attributes) => {
				expectTypeOf(attributes).toEqualTypeOf<SessionRow>();
				return { ipAddress: attributes.ipAddress };
			},
		},
		user: {
			mapUserAttributes: (attributes) => {
				expectTypeOf(attributes).toEqualTypeOf<UserRow>();
				return { email: attributes.email };
			},
		},
	});
}

type TestNyx = ReturnType<typeof createNyx>;

describe("types", () => {
	test("infers the session and user from a Nyx instance", () => {
		type Session = InferSession<TestNyx>;
		type User = InferUser<TestNyx>;

		expectTypeOf<keyof Session>().toEqualTypeOf<"id" | "createdAt" | "lastVerifiedAt" | "ipAddress" | "user">();
		expectTypeOf<Session["ipAddress"]>().toEqualTypeOf<string>();
		expectTypeOf<Session["user"]>().toEqualTypeOf<User>();
		expectTypeOf<keyof User>().toEqualTypeOf<"id" | "email">();
	});

	test("infers the attributes of a class adapter", () => {
		(adapter: ClassAdapter) =>
			new Nyx({
				adapter,
				session: {
					mapSessionAttributes: (attributes) => {
						expectTypeOf(attributes).toEqualTypeOf<SessionRow>();
						return {};
					},
				},
				user: {
					mapUserAttributes: (attributes) => {
						expectTypeOf(attributes).toEqualTypeOf<UserRow>();
						return {};
					},
				},
			});
	});

	test("returns the same session type from create and validateToken", () => {
		async (nyx: TestNyx) => {
			const { value } = await nyx.session.create("user-1", { ipAddress: "1.2.3.4" });
			expectTypeOf(value).toEqualTypeOf<InferSession<TestNyx>>();
			expectTypeOf(await nyx.session.validateToken("token")).toEqualTypeOf<InferSession<TestNyx> | null>();
		};
	});

	test("Jsonify matches what JSON does to a value", () => {
		type Input = { date: Date; optional?: Date; nullable: Date | null; list: { at: Date }[]; big: bigint; method(): void; any: unknown };
		type Output = { date: string; optional?: string; nullable: string | null; list: { at: string }[]; any: unknown };
		expectTypeOf<Jsonify<Input>>().toEqualTypeOf<Output>();
	});

	test("access token sessions keep the dates of nyx-auth only", () => {
		const createDatesNyx = (adapter: TestAdapter) =>
			new Nyx({
				adapter,
				session: { mapSessionAttributes: () => ({ seenAt: new Date() }) },
				user: { mapUserAttributes: ({ email }) => ({ email, joinedAt: new Date() }) },
			});
		type AccessSession = InferAccessTokenSession<ReturnType<typeof createDatesNyx>>;

		expectTypeOf<AccessSession["createdAt"]>().toEqualTypeOf<Date>();
		expectTypeOf<AccessSession["seenAt"]>().toEqualTypeOf<string>();
		expectTypeOf<AccessSession["user"]["joinedAt"]>().toEqualTypeOf<string>();
		expectTypeOf<AccessSession["user"]["email"]>().toEqualTypeOf<string>();
	});

	test("writes accept the insert attributes only", () => {
		async (nyx: TestNyx) => {
			// @ts-expect-error -- ipAddress is required
			await nyx.session.create("user-1", {});
			// @ts-expect-error -- not a session attribute
			await nyx.session.create("user-1", { ipAddress: "1.2.3.4", unknown: true });
			// @ts-expect-error -- passwordHash is required
			await nyx.user.create({ email: "a@b.c" });

			await nyx.session.updateAttributes("session-1", { userAgent: null });
			// @ts-expect-error -- wrong type
			await nyx.session.updateAttributes("session-1", { ipAddress: 1 });
			// @ts-expect-error -- reserved column
			await nyx.session.updateAttributes("session-1", { userId: "user-2" });
		};
	});

	test("raw returns every stored attribute, findUnique the mapped ones", () => {
		async (nyx: TestNyx) => {
			type RawUser = InferRawUser<TestNyx>;
			expectTypeOf<keyof RawUser>().toEqualTypeOf<"id" | keyof UserRow>();
			expectTypeOf<RawUser["passwordHash"]>().toEqualTypeOf<string>();

			expectTypeOf(await nyx.user.raw.findUnique("email", "a@b.c")).toEqualTypeOf<RawUser | null>();
			expectTypeOf(await nyx.user.findUnique("email", "a@b.c")).toEqualTypeOf<InferUser<TestNyx> | null>();
		};
	});

	test("findUnique infers the fields and their values", () => {
		async (nyx: TestNyx) => {
			expectTypeOf(nyx.user.findUnique).parameter(0).toEqualTypeOf<"id" | keyof UserRow>();

			await nyx.user.findUnique("id", "user-1");
			await nyx.user.findUnique("phone", "123");
			// @ts-expect-error -- any number of users can have no phone
			await nyx.user.findUnique("phone", null);
			// @ts-expect-error -- wrong type
			await nyx.user.findUnique("email", 1);
			// @ts-expect-error -- not a user field
			await nyx.user.findUnique("unknown", "a@b.c");
		};
	});

	test("rejects mappers returning keys set by nyx-auth", () => {
		const adapter = new MockAdapter();
		const session = { mapSessionAttributes: () => ({}) };
		const user = { mapUserAttributes: () => ({}) };

		// @ts-expect-error -- `id` is reserved
		new Nyx({ adapter, session, user: { mapUserAttributes: () => ({ id: "spoofed" }) } });
		// @ts-expect-error -- `createdAt` is reserved on sessions
		new Nyx({ adapter, user, session: { mapSessionAttributes: () => ({ createdAt: new Date() }) } });
		// @ts-expect-error -- `user` is reserved on sessions
		new Nyx({ adapter, user, session: { mapSessionAttributes: () => ({ user: "spoofed" }) } });
		// `createdAt` is only managed by nyx-auth on sessions
		new Nyx({ adapter, session, user: { mapUserAttributes: () => ({ createdAt: new Date() }) } });
	});

	test("Attributes accepts the same shape for inserts by default", () => {
		expectTypeOf<Attributes<UserRow>["insert"]>().toEqualTypeOf<UserRow>();
	});
});
