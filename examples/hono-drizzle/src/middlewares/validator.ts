import { zValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import z from "zod";

export const validator = <T extends z.ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) =>
	zValidator(target, schema, (result, c) => {
		if (!result.success) {
			return c.json(
				{
					code: "VALIDATION_ERROR",
					message: "Invalid request payload",
					issues: z.flattenError(result.error).fieldErrors,
				},
				422
			);
		}
	});
