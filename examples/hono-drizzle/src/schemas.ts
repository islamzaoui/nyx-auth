import { z } from "zod";

// Passwords are hashed with argon2id, which has no practical input limit. The upper
// bound only stops clients from making the server hash very large bodies.
export const credentialsSchema = z.object({
	username: z
		.string()
		.trim()
		.min(3)
		.max(32)
		.regex(/^[a-zA-Z0-9_.-]+$/, "Only letters, numbers, `_`, `.` and `-` are allowed"),
	password: z.string().min(8).max(256),
});
