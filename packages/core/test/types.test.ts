import { describe, expectTypeOf, test } from "bun:test";
import { type Adapter, type Attributes, type InferSessionAttributes, type InferUserAttributes, Nyx } from "../src";

type SessionAttrs = Attributes<{ ipAddress: string | null; secret: string }, { ipAddress?: string | null; secret: string }>;
type UserAttrs = Attributes<{ email: string; passwordHash: string }, { email: string; passwordHash: string }>;

const adapter = {} as Adapter<SessionAttrs, UserAttrs>;

const nyx = new Nyx({
	adapter,
	session: { mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }) },
	user: { mapUserAttributes: (attributes) => ({ email: attributes.email }) },
});

// These tests only exist for the compiler: `tsc` fails if inference regresses.
describe("type inference", () => {
	test("InferSessionAttributes and InferUserAttributes read the adapter", () => {
		expectTypeOf<InferSessionAttributes<typeof adapter>>().toEqualTypeOf<SessionAttrs>();
		expectTypeOf<InferUserAttributes<typeof adapter>>().toEqualTypeOf<UserAttrs>();
	});

	test("mappers receive the selected attributes", () => {
		new Nyx({
			adapter,
			session: {
				mapSessionAttributes: (attributes) => {
					expectTypeOf(attributes).toEqualTypeOf<{ ipAddress: string | null; secret: string }>();
					return attributes;
				},
			},
			user: {
				mapUserAttributes: (attributes) => {
					expectTypeOf(attributes).toEqualTypeOf<{ email: string; passwordHash: string }>();
					return attributes;
				},
			},
		});
	});

	test("$infer follows the mapper return types", () => {
		expectTypeOf<typeof nyx.session.$infer>().toMatchTypeOf<{
			id: string;
			userId: string;
			createdAt: Date;
			lastVerifiedAt: Date;
			ipAddress: string | null;
		}>();
		expectTypeOf<typeof nyx.session.$infer>().not.toHaveProperty("secret");
		expectTypeOf<typeof nyx.user.$infer>().toEqualTypeOf<{ id: string } & { email: string }>();
		expectTypeOf<typeof nyx.user.$infer>().not.toHaveProperty("passwordHash");
	});
});
