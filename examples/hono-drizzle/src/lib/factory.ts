import { createFactory } from "hono/factory";
import type { Env } from "hono/types";
import type { AuthSession } from "./auth/nyx";

export interface BaseEnv extends Env {
	Variables: {
		session: AuthSession | null;
	};
}

export const baseFactory = createFactory<BaseEnv>();
