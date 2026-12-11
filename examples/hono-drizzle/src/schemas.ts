import { z } from "zod";

// bcrypt/argon2 implementations commonly cap input; keep an upper bound to avoid hashing huge bodies
export const credentialsSchema = z.object({
	username: z
		.string()
		.trim()
		.min(3)
		.max(32)
		.regex(/^[a-zA-Z0-9_.-]+$/, "Only letters, numbers, `_`, `.` and `-` are allowed"),
	password: z.string().min(8).max(72),
});
