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
		expectTypeOf<InferUserAttributes<typeof adapter>>().toEqualTypeOf<
			Attributes<UserAttrs["select"], UserAttrs["insert"], "email" | "passwordHash">
		>();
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

describe("optional configuration", () => {
	test("mappers are optional and expose nothing when omitted", () => {
		const plain = new Nyx({ adapter });
		expectTypeOf<typeof plain.session.$infer>().not.toHaveProperty("ipAddress");
		expectTypeOf<typeof plain.user.$infer>().toEqualTypeOf<{ id: string } & Record<never, never>>();
	});

	test("session.create only requires attributes when the insert type has required keys", () => {
		type OptionalSession = Attributes<{ ipAddress: string | null }, { ipAddress?: string | null }>;
		const optional = new Nyx({ adapter: {} as Adapter<OptionalSession, UserAttrs> });
		expectTypeOf(optional.session.create).parameters.toEqualTypeOf<[userId: string, attributes?: { ipAddress?: string | null }]>();
		expectTypeOf(nyx.session.create).parameters.toEqualTypeOf<[userId: string, attributes: { ipAddress?: string | null; secret: string }]>();
	});

	test("a mapper is required when its exposed attributes have required keys", () => {
		// @ts-expect-error the user attributes have a required key, so the mapper cannot be omitted
		new Nyx<typeof adapter, Record<never, never>, { email: string }>({ adapter });
		new Nyx<typeof adapter, Record<never, never>, { email: string }>({
			adapter,
			user: { mapUserAttributes: (attributes) => ({ email: attributes.email }) },
		});
	});

	test("validateToken accepts null and undefined", () => {
		expectTypeOf(nyx.session.validateToken).parameters.toEqualTypeOf<[token: string | null | undefined]>();
	});
});
