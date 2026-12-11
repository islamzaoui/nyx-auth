import { baseFactory } from "@/lib/factory";
import { fail, internalError } from "@/lib/response";
import { indexRoute } from "@/routes/index.route";

const app = baseFactory
	.createApp()
	.route("/", indexRoute)
	.notFound((c) => fail(c, 404, "NOT_FOUND", "Route not found"))
	.onError((error, c) => {
		return internalError(c, "handle request", error);
	});

export default app;
