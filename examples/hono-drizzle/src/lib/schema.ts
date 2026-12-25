import z from "zod";

const emailSchema = z.email("Invalid email address").toLowerCase();
const passwordSchema = z
	.string("Password is required")
	.min(8, "Password must be at least 8 characters long")
	.max(71, "Password must be at most 71 characters long")
	.regex(
		/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]+$/,
		"Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character"
	);

export const registerSchema = z
	.object({
		email: z.email("Invalid email address").toLowerCase(),
		password: passwordSchema,
		confirmPassword: z.string("Confirm password is required"),
	})
	.refine((data) => data.password === data.confirmPassword, {
		message: "Passwords do not match",
		path: ["confirmPassword"],
	});

export const loginSchema = z.object({
	email: emailSchema,
	password: z.string("Password is required"),
});
