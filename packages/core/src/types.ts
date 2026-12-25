import type { Attributes, DatabaseUser } from "./adapter";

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

/** Builds the public user. The base fields are spread last so mapped attributes can never override them. */
export function toNyxUser<Select extends object, UserAttrs extends object>(
	user: DatabaseUser<Select>,
	mapUserAttributes: (attributes: Select) => UserAttrs
): NyxUser<UserAttrs> {
	return { ...mapUserAttributes(user.attributes), id: user.id };
}
