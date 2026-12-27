import type { InferAccessTokenSession } from "@nyx-auth/core";
import { Nyx, TimeSpan } from "@nyx-auth/core";
import { password } from "@nyx-auth/core/plugins";
import { sqliteAdapter } from "@nyx-auth/drizzle-adapter/sqlite";

import { db } from "./db";
import { sessions, users } from "./db/schema";
import { argon2idHasher } from "./password";

/** How long a session, and the cookie holding its refresh token, lasts without activity. */
export const SESSION_TIMEOUT = new TimeSpan(10, "d");

// New on every start, like the in-memory database. In a real app, load it from an
// environment variable, so that restarts and other servers accept the same tokens.
const ACCESS_TOKEN_SECRET = crypto.getRandomValues(new Uint8Array(32));

export const nyx = new Nyx({
	adapter: sqliteAdapter({ db, tables: { sessions, users } }),
	plugins: [password({ identifiers: ["email"], hashField: "passwordHash", hasher: argon2idHasher })],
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
		accessToken: { key: { secret: ACCESS_TOKEN_SECRET }, expiresIn: new TimeSpan(5, "m") },
		mapSessionAttributes: (attributes) => ({
			ipAddress: attributes.ipAddress,
			userAgent: attributes.userAgent,
		}),
	},
});

/** The session read from an access token, whose mapped dates are strings. */
export type AccessSession = InferAccessTokenSession<typeof nyx>;
