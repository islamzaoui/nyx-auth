const SESSION_RESERVED_KEYS = new Set(["id", "userId", "secretHash", "createdAt", "lastVerifiedAt"]);
const USER_RESERVED_KEYS = new Set(["id"]);

export function stripSessionReservedAttributes(attributes: object | undefined): Record<string, unknown> {
	const result: Record<string, unknown> = { ...attributes };
	for (const key of SESSION_RESERVED_KEYS) {
		delete result[key];
	}
	dropUndefinedValues(result);
	return result;
}

export function stripUserReservedAttributes(attributes: object | undefined): Record<string, unknown> {
	const result: Record<string, unknown> = { ...attributes };
	for (const key of USER_RESERVED_KEYS) {
		delete result[key];
	}
	dropUndefinedValues(result);
	return result;
}

function dropUndefinedValues(values: Record<string, unknown>): void {
	for (const [key, value] of Object.entries(values)) {
		if (value === undefined) {
			delete values[key];
		}
	}
}
