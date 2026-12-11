import { Nyx } from "@nyx-auth/core";
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";
import { db } from "../db";
import { sessions, users } from "../db/schema";

export const nyx = new Nyx({
	adapter: DrizzleAdapter.sqlite({ db, tables: { sessions, users } }),
	user: {
		// Never expose the password hash to the application layer
		mapUserAttributes: (attributes) => ({
			username: attributes.username,
			createdAt: attributes.createdAt,
			updatedAt: attributes.updatedAt,
		}),
	},
	session: {
		mapSessionAttributes: (attributes) => ({
			ipAddress: attributes.ipAddress,
			userAgent: attributes.userAgent,
		}),
	},
});

export type Session = typeof nyx.session.$infer;
export type User = typeof nyx.user.$infer;

export type AuthSession = Omit<Session, "userId"> & {
	user: User;
};
