import { index, snakeCase } from "drizzle-orm/sqlite-core";

export const users = snakeCase.table("users", (t) => ({
	// Required user attributes
	id: t.text().primaryKey().$default(crypto.randomUUID),
	// Additional user attributes
	username: t.text().notNull().unique(),
	passwordHash: t.text().notNull(),
	createdAt: t
		.integer({ mode: "timestamp" })
		.notNull()
		.$default(() => new Date()),
	updatedAt: t
		.integer({ mode: "timestamp" })
		.notNull()
		.$default(() => new Date()),
}));

export const sessions = snakeCase.table(
	"sessions",
	(t) => ({
		// Required session attributes
		id: t.text().primaryKey(),
		userId: t
			.text()
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		secretHash: t.blob({ mode: "buffer" }).notNull(),
		createdAt: t.integer({ mode: "timestamp" }).notNull(),
		lastVerifiedAt: t.integer({ mode: "timestamp" }).notNull(),
		// Additional session attributes
		ipAddress: t.text().notNull(),
		userAgent: t.text().notNull(),
	}),
	(t) => [index("sessions_user_id_idx").on(t.userId), index("sessions_last_verified_at_idx").on(t.lastVerifiedAt)]
);
