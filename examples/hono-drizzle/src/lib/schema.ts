import z from "zod";

// Uppercase letters are rejected rather than converted, so the user's input is never silently changed
const emailSchema = z
	.email("Invalid email address")
	.max(100, "Email address must be at most 100 characters long")
	.regex(/^[^A-Z]*$/, "Email address must be lowercase");
// No rules on which characters to include, as they don't stop weak passwords.
// In production, check passwords against known breaches instead, e.g. with Have I Been Pwned.
const passwordSchema = z
	.string("Password is required")
	.min(8, "Password must be at least 8 characters long")
	.max(100, "Password must be at most 100 characters long")
	.regex(/^(?! )[ -~]*(?<! )$/, "Password can only contain ASCII letters, numbers, symbols and spaces, and can't start or end with a space");

export const registerSchema = z
	.object({
		email: emailSchema,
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
