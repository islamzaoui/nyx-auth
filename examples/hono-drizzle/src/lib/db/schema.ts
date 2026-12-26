import { defineRelations } from "drizzle-orm";
import { index, snakeCase } from "drizzle-orm/sqlite-core";

export const users = snakeCase.table("users", (t) => ({
	// Required fields for the user table
	id: t
		.text("id")
		.primaryKey()
		.$default(() => crypto.randomUUID()),
	// Additional user attributes
	// The unique constraint is case-sensitive, so only lowercase emails are accepted (see `emailSchema`)
	email: t.text().notNull().unique(),
	passwordHash: t.text().notNull(),
	createdAt: t
		.integer({ mode: "timestamp" })
		.notNull()
		.$default(() => new Date()),
	updatedAt: t
		.integer({ mode: "timestamp" })
		.notNull()
		.$default(() => new Date())
		.$onUpdate(() => new Date()),
}));

export const sessions = snakeCase.table(
	"sessions",
	(t) => ({
		// Required fields for the session table
		id: t.text().primaryKey(),
		userId: t
			.text()
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		secretHash: t.blob({ mode: "buffer" }).notNull(),
		createdAt: t.integer({ mode: "timestamp" }).notNull(),
		lastVerifiedAt: t.integer({ mode: "timestamp" }).notNull(),
		// Additional fields for the session table
		ipAddress: t.text().notNull(),
		userAgent: t.text().notNull(),
	}),
	(t) => [index("sessions_user_id_idx").on(t.userId), index("sessions_last_verified_at_idx").on(t.lastVerifiedAt)]
);

export const relations = defineRelations({ users, sessions }, (r) => ({
	users: {
		sessions: r.many.sessions(),
	},
	sessions: {
		user: r.one.users({
			from: r.sessions.userId,
			to: r.users.id,
			optional: false,
		}),
	},
}));
