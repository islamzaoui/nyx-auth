/**
 * Receives what nyx-auth can't report by throwing, set with the `logger`
 * option.
 *
 * Methods are called with a single string, which every common logger accepts,
 * so `console`, Pino, Winston and others can be passed as is.
 *
 * Session tokens and secrets are never logged.
 */
export interface Logger {
	/** Called with the reason a session token, an access token or a password was rejected. */
	debug(message: string): void;
	/** Called with the reason a best-effort write failed, or a change could not be undone. */
	warn(message: string): void;
}

/**
 * Wraps the logger given by the application, so that a missing or throwing
 * logger never changes the result of an operation.
 */
export function createSafeLogger(logger: Logger | undefined): Logger {
	return {
		debug: (message) => {
			try {
				logger?.debug(message);
			} catch {}
		},
		warn: (message) => {
			try {
				logger?.warn(message);
			} catch {}
		},
	};
}

/**
 * Describes a caught value on one line, including its causes, since the reason
 * a database write failed is usually in the innermost one.
 */
export function describeError(error: unknown): string {
	const messages: string[] = [];
	const seen = new Set<unknown>();
	let current = error;
	while (current instanceof Error && !seen.has(current)) {
		seen.add(current);
		messages.push(current.message);
		current = current.cause;
	}
	if (messages.length === 0) return typeof error === "string" ? error : "unknown error";
	return messages.join(": ").replace(/\s+/g, " ");
}
