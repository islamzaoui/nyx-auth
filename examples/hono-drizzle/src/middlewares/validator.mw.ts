import { zValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import { type ZodType, z } from "zod";
import { fail } from "../lib/response";

export const validate = <T extends ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) =>
	zValidator(target, schema, (result, c) => {
		if (!result.success) {
			const issues = z.flattenError(result.error).fieldErrors;
			return fail(c, 400, "VALIDATION_ERROR", "Invalid request", { issues });
		}
	});
