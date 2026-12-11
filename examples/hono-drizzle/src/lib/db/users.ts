import { eq } from "drizzle-orm";
import { db } from ".";
import { sessions, users } from "./schema";

export async function findUserByUsername(username: string) {
	return (await db.select().from(users).where(eq(users.username, username)).get()) ?? null;
}

export async function listUserSessions(userId: string) {
	return db
		.select({
			id: sessions.id,
			ipAddress: sessions.ipAddress,
			userAgent: sessions.userAgent,
			createdAt: sessions.createdAt,
			lastVerifiedAt: sessions.lastVerifiedAt,
		})
		.from(sessions)
		.where(eq(sessions.userId, userId))
		.all();
}
