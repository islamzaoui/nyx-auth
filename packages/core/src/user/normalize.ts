/**
 * Functions that normalize user attributes, by attribute name.
 *
 * @typeParam Select - The user attributes read from the database.
 */
export type NormalizeUserAttributes<Select extends object> = {
	[Key in keyof Select]?: (value: NonNullable<Select[Key]>) => NonNullable<Select[Key]>;
};

/** Applies the `user.normalize` option to values on their way to the adapter. */
export class UserNormalizer {
	private readonly rules: Map<string, (value: unknown) => unknown>;

	constructor(rules: object = {}) {
		this.rules = new Map(Object.entries(rules).filter(([, rule]) => rule !== undefined));
	}

	/** Normalizes the value of a field. `null` and `undefined` are kept as is. */
	value<Value>(field: string, value: Value): Value {
		const rule = this.rules.get(field);
		// Rules return the type they are given, see `NormalizeUserAttributes`
		return rule && value !== null && value !== undefined ? (rule(value) as Value) : value;
	}

	/** Returns a copy of the attributes with every value normalized. */
	attributes<A extends object>(attributes: A): A {
		const result = { ...attributes };
		for (const key of this.rules.keys()) {
			if (Object.hasOwn(result, key)) Reflect.set(result, key, this.value(key, Reflect.get(result, key)));
		}
		return result;
	}
}
