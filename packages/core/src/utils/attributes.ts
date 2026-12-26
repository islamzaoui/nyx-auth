const SESSION_RESERVED_KEYS = new Set(["id", "userId", "secretHash", "createdAt", "lastVerifiedAt"]);
const USER_RESERVED_KEYS = new Set(["id"]);

// Keys set to `undefined` are dropped from the spread result, so callers
// passing a partial object built from a deserialized shape cannot clobber
// stored attributes with `undefined`. Note the asymmetry: `null` is kept
// (and persists as SQL NULL), while `undefined` is a no-op.

export function stripSessionReservedAttributes<A extends object>(attributes: A): A {
	const result = { ...attributes };
	for (const key of SESSION_RESERVED_KEYS) {
		Reflect.deleteProperty(result, key);
	}
	dropUndefinedValues(result);
	return result;
}

export function stripUserReservedAttributes<A extends object>(attributes: A): A {
	const result = { ...attributes };
	for (const key of USER_RESERVED_KEYS) {
		Reflect.deleteProperty(result, key);
	}
	dropUndefinedValues(result);
	return result;
}

function dropUndefinedValues(values: object): void {
	for (const key of Object.keys(values)) {
		if (Reflect.get(values, key) === undefined) {
			Reflect.deleteProperty(values, key);
		}
	}
}
