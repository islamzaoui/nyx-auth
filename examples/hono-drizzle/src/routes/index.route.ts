import { baseFactory } from "@/lib/factory";
import { ok } from "@/lib/response";
import { auth } from "@/middlewares/auth.mw";
import { authRoute } from "./auth.route";

export const indexRoute = baseFactory
	.createApp()
	.use(auth)
	.get("/", (c) => ok(c, "Hello Hono!"))
	.route("/auth", authRoute);
