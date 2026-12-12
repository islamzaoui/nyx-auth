import { HTTPException } from "hono/http-exception";
import { nyx } from "@/lib/auth/nyx";
import { baseFactory } from "@/lib/factory";
import { fail, internalError } from "@/lib/response";
import { indexRoute } from "@/routes/index.route";

const app = baseFactory
	.createApp()
	.route("/", indexRoute)
	.notFound((c) => fail(c, 404, "NOT_FOUND", "Route not found"))
	.onError((error, c) => {
		// Client errors thrown by Hono itself (e.g. a malformed JSON body) keep their status.
		if (error instanceof HTTPException && error.status < 500) {
			return fail(c, error.status, "VALIDATION_ERROR", error.message || "Invalid request");
		}
		return internalError(c, "handle request", error);
	});

// Expired sessions are only deleted when someone presents them, so sweep the rest
// periodically. Do this from a scheduled job (cron, a worker) in a real deployment,
// especially with several instances.
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
setInterval(() => {
	nyx.session.invalidateExpiredSessions().catch((error: unknown) => console.error("Failed to delete expired sessions:", error));
}, SWEEP_INTERVAL_MS).unref();

export default app;
