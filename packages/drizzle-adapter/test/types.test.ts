import { Database } from "bun:sqlite";
import { describe, expectTypeOf, test } from "bun:test";
import { type InferSessionAttributes, type InferUserAttributes, Nyx } from "@nyx-auth/core";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { blob, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { DrizzleAdapter } from "../src";

const users = sqliteTable("users", {
	id: text("id").primaryKey(),
	email: text("email").notNull(),
	nickname: text("nickname"),
	role: text("role").notNull().default("member"),
});

const sessions = sqliteTable("sessions", {
	id: text("id").primaryKey(),
	userId: text("user_id").notNull(),
	secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
	createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
	lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
	ipAddress: text("ip_address"),
	userAgent: text("user_agent").notNull(),
});

const adapter = DrizzleAdapter.sqlite({ db: drizzle({ client: new Database(":memory:") }), tables: { sessions, users } });

const nyx = new Nyx({
	adapter,
	session: { mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }) },
	user: { mapUserAttributes: (attributes) => ({ email: attributes.email, role: attributes.role }) },
});

// These tests only exist for the compiler: `tsc` fails if inference regresses.
describe("type inference", () => {
	test("adapter attributes exclude base columns", () => {
		type S = InferSessionAttributes<typeof adapter>;
		type U = InferUserAttributes<typeof adapter>;

		expectTypeOf<S["select"]>().toEqualTypeOf<{ ipAddress: string | null; userAgent: string }>();
		expectTypeOf<S["insert"]>().toEqualTypeOf<{ ipAddress?: string | null; userAgent: string }>();
		expectTypeOf<U["select"]>().toEqualTypeOf<{ email: string; nickname: string | null; role: string }>();
		expectTypeOf<U["insert"]>().toEqualTypeOf<{ email: string; nickname?: string | null; role?: string }>();
	});

	test("mappers receive the selected attributes", () => {
		new Nyx({
			adapter,
			session: {
				mapSessionAttributes: (attributes) => {
					expectTypeOf(attributes).toEqualTypeOf<{ ipAddress: string | null; userAgent: string }>();
					return attributes;
				},
			},
			user: {
				mapUserAttributes: (attributes) => {
					expectTypeOf(attributes).toEqualTypeOf<{ email: string; nickname: string | null; role: string }>();
					return attributes;
				},
			},
		});
	});

	test("public shapes follow the mappers", () => {
		expectTypeOf<typeof nyx.session.$infer>().toMatchTypeOf<{
			id: string;
			userId: string;
			createdAt: Date;
			lastVerifiedAt: Date;
			ipAddress: string | null;
		}>();
		expectTypeOf<typeof nyx.session.$infer>().not.toHaveProperty("userAgent");
		expectTypeOf<typeof nyx.user.$infer>().toEqualTypeOf<{ id: string } & { email: string; role: string }>();
		expectTypeOf<typeof nyx.user.$infer>().not.toHaveProperty("nickname");
	});

	test("create takes insert shapes", () => {
		expectTypeOf<Parameters<typeof nyx.user.create>[0]>().toEqualTypeOf<{ email: string; nickname?: string | null; role?: string }>();
		expectTypeOf<Parameters<typeof nyx.session.create>[1]>().toEqualTypeOf<{ ipAddress?: string | null; userAgent: string }>();
		expectTypeOf<Awaited<ReturnType<typeof nyx.user.create>>>().toEqualTypeOf<{ id: string } & { email: string; role: string }>();
	});

	test("updates take partial selected attributes", () => {
		expectTypeOf<Parameters<typeof nyx.user.updateAttributes>[1]>().toEqualTypeOf<
			Partial<{ email: string; nickname: string | null; role: string }>
		>();
		expectTypeOf<Parameters<typeof nyx.session.updateAttributes>[2]>().toEqualTypeOf<Partial<{ ipAddress: string | null; userAgent: string }>>();
	});

	test("wrong shapes are rejected", () => {
		// The calls are only type-checked, they are never run.
		const wrongShapes = () => {
			// @ts-expect-error `email` is required
			void nyx.user.create({});
			// @ts-expect-error `email` must be a string
			void nyx.user.create({ email: 1 });
			// @ts-expect-error unknown attribute
			void nyx.user.create({ email: "a", unknown: true });
			// @ts-expect-error `userAgent` is required
			void nyx.session.create("id", { ipAddress: "1.1.1.1" });
			// @ts-expect-error wrong type
			void nyx.user.updateAttributes("id", { email: 1 });
			// @ts-expect-error `email` must be looked up by a string
			void nyx.user.getBy("email", 1);
		};
		void wrongShapes;
	});
});
