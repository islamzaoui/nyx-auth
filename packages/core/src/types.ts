import type { Attributes } from "./adapter/models";

/** The session fields managed by nyx-auth. */
interface BaseSession {
	/** The session id. Not a secret, but never a credential either. */
	id: string;
	/** When the session was created. */
	createdAt: Date;
	/** When the session was last verified. */
	lastVerifiedAt: Date;
}

/** The user fields managed by nyx-auth. */
interface BaseUser {
	/** The user id. */
	id: string;
}

/**
 * A user as exposed to the application: the `id` managed by nyx-auth, plus
 * the attributes returned by `mapUserAttributes`.
 *
 * Usually derived with {@link InferUser} rather than written by hand.
 *
 * @typeParam UserAttrs - The mapped user attributes.
 */
export type NyxUser<UserAttrs extends object = object> = UserAttrs & BaseUser;

/**
 * A session as exposed to the application: the fields managed by nyx-auth,
 * the attributes returned by `mapSessionAttributes`, and the user the session
 * belongs to.
 *
 * Usually derived with {@link InferSession} rather than written by hand.
 *
 * @typeParam SessionAttrs - The mapped session attributes.
 * @typeParam UserAttrs - The mapped user attributes.
 */
export type NyxSession<SessionAttrs extends object = object, UserAttrs extends object = object> = SessionAttrs &
	BaseSession & {
		/** The user this session belongs to. */
		user: NyxUser<UserAttrs>;
	};

/**
 * What a value becomes after `JSON.stringify` and `JSON.parse`, e.g. a `Date`
 * becomes a `string`. Properties JSON can't hold, such as functions, are dropped.
 */
export type Jsonify<T> = unknown extends T
	? T
	: T extends { toJSON(key?: string): infer Json }
		? Json
		: T extends string | number | boolean | null
			? T
			: T extends bigint | symbol | undefined | ((...args: never[]) => unknown)
				? never
				: T extends readonly unknown[]
					? { [Index in keyof T]: Jsonify<T[Index]> }
					: JsonifyObject<T>;

type JsonifyObject<T> = {
	[Key in keyof T as Key extends string | number ? ([Jsonify<T[Key]>] extends [never] ? never : Key) : never]: Jsonify<T[Key]>;
};

/**
 * A session read from an access token: a {@link NyxSession} whose mapped
 * attributes went through JSON. `createdAt` and `lastVerifiedAt` are still dates.
 *
 * Usually derived with {@link InferAccessTokenSession} rather than written by hand.
 *
 * @typeParam SessionAttrs - The mapped session attributes.
 * @typeParam UserAttrs - The mapped user attributes.
 */
export type AccessTokenSession<SessionAttrs extends object = object, UserAttrs extends object = object> = NyxSession<
	JsonifyObject<SessionAttrs>,
	JsonifyObject<UserAttrs>
>;

// `object &` keeps these from being weak types, which would reject every
// mapper that returns none of the listed keys.
type WithoutKeys<Keys extends PropertyKey> = object & { readonly [Key in Keys]?: never };

/** What `mapSessionAttributes` may return: any object without the keys set by nyx-auth. */
export type MappedSessionAttributes = WithoutKeys<keyof NyxSession>;

/** What `mapUserAttributes` may return: any object without the keys set by nyx-auth. */
export type MappedUserAttributes = WithoutKeys<keyof NyxUser>;

/**
 * The {@link NyxSession} type of a `Nyx` instance.
 *
 * ```ts
 * export type Session = InferSession<typeof nyx>;
 * ```
 */
export type InferSession<N extends { session: { validateToken(token: string): Promise<object | null> } }> = NonNullable<
	Awaited<ReturnType<N["session"]["validateToken"]>>
>;

/**
 * The {@link AccessTokenSession} type of a `Nyx` instance.
 *
 * ```ts
 * export type AccessSession = InferAccessTokenSession<typeof nyx>;
 * ```
 */
export type InferAccessTokenSession<N extends { session: { verifyAccessToken(token: string): Promise<object | null> } }> = NonNullable<
	Awaited<ReturnType<N["session"]["verifyAccessToken"]>>
>;

/**
 * The {@link NyxUser} type of a `Nyx` instance.
 *
 * ```ts
 * export type User = InferUser<typeof nyx>;
 * ```
 */
export type InferUser<N extends { user: { get(id: string): Promise<object | null> } }> = NonNullable<Awaited<ReturnType<N["user"]["get"]>>>;

/**
 * The unmapped user type of a `Nyx` instance, with every stored attribute.
 *
 * ```ts
 * export type RawUser = InferRawUser<typeof nyx>;
 * ```
 */
export type InferRawUser<N extends { user: { raw: { get(id: string): Promise<object | null> } } }> = NonNullable<
	Awaited<ReturnType<N["user"]["raw"]["get"]>>
>;

/** The fields of a stored user. Which of them are unique is only known to the adapter, at runtime. */
export type UserField<Select extends object> = Extract<keyof NyxUser<Select>, string>;

/** The value to look a user up by. Never `null`, which any number of users can have in a unique column. */
export type UserFieldValue<Select extends object, Field extends UserField<Select>> = NonNullable<NyxUser<Select>[Field]>;

/** The session {@link Attributes} of an adapter, read from the method that takes and returns them. */
export type AdapterSessionAttributes<A> = A extends {
	insertSession(session: { attributes: infer Insert extends object }): Promise<{ attributes: infer Select extends object }>;
}
	? Attributes<Select, Insert>
	: never;

/** The user {@link Attributes} of an adapter, read from the method that takes and returns them. */
export type AdapterUserAttributes<A> = A extends {
	insertUser(user: { attributes: infer Insert extends object }): Promise<{ attributes: infer Select extends object }>;
}
	? Attributes<Select, Insert>
	: never;
