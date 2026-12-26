import type { InferSession } from "@nyx-auth/core";
import { Nyx, TimeSpan } from "@nyx-auth/core";
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";

import { db } from "./db";
import { sessions, users } from "./db/schema";

/** How long a session, and the cookie holding its token, lasts without activity. */
export const SESSION_TIMEOUT = new TimeSpan(10, "d");

export const nyx = new Nyx({
	adapter: DrizzleAdapter.sqlite({ db, tables: { sessions, users } }),
	user: {
		// Never expose the password hash to the application layer
		mapUserAttributes: (attributes) => ({
			email: attributes.email,
			createdAt: attributes.createdAt,
			updatedAt: attributes.updatedAt,
		}),
	},
	session: {
		inactivityTimeout: SESSION_TIMEOUT,
		mapSessionAttributes: (attributes) => ({
			ipAddress: attributes.ipAddress,
			userAgent: attributes.userAgent,
		}),
	},
});

export type Session = InferSession<typeof nyx>;
