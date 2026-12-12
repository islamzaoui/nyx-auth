import { z } from "zod";

// Usernames are lowercased so "Alice" and "alice" are the same account on every database
// (MySQL's default collation is case-insensitive, SQLite and PostgreSQL are not).
// Passwords are hashed with argon2id, which has no practical input limit. The upper
// bound only stops clients from making the server hash very large bodies.
export const credentialsSchema = z.object({
	username: z
		.string()
		.trim()
		.toLowerCase()
		.min(3)
		.max(32)
		.regex(/^[a-zA-Z0-9_.-]+$/, "Only letters, numbers, `_`, `.` and `-` are allowed"),
	password: z.string().min(8).max(256),
});

export const changePasswordSchema = z.object({
	currentPassword: z.string().min(1).max(256),
	newPassword: credentialsSchema.shape.password,
});
