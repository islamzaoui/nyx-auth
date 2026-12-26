import type { Adapter } from "./adapter";

/**
 * Describes the two shapes of an entity's attributes: how they are stored
 * (`select`) and how they are provided when inserting (`insert`).
 *
 * @typeParam Select - The attribute shape read from the database.
 * @typeParam Insert - The attribute shape accepted when inserting. Defaults to `Select`.
 */
export type Attributes<Select extends object = object, Insert extends object = Select> = {
	select: Select;
	insert: Insert;
};

/**
 * A session row as stored by an {@link Adapter}.
 *
 * @typeParam A - The shape of the session attributes.
 */
export interface DatabaseSession<A extends object = object> {
	/** The session id, also the first part of the session token. */
	id: string;
	/** The id of the user this session belongs to. */
	userId: string;
	/** The hash of the session secret, never expose this. */
	secretHash: Uint8Array;
	/** When the session was created. Used for expiry with an absolute timeout. */
	createdAt: Date;
	/** When the session was last verified. Used for inactivity-based expiry. */
	lastVerifiedAt: Date;
	/** Custom attributes stored alongside the base columns. */
	attributes: A;
}

/**
 * The dates at or before which sessions are expired. A session is expired
 * when it matches any of the cutoffs that are set.
 */
export interface SessionExpiryCutoffs {
	/** Set when an inactivity timeout is configured. */
	lastVerifiedAt?: Date;
	/** Set when an absolute timeout is configured. */
	createdAt?: Date;
}

/**
 * A user row as stored by an {@link Adapter}.
 *
 * @typeParam A - The shape of the user attributes.
 */
export interface DatabaseUser<A extends object = object> {
	/** The user id. */
	id: string;
	/** Custom attributes stored alongside the base column. */
	attributes: A;
}

/**
 * The changes to write to a session row. Omitted fields are left untouched.
 *
 * @typeParam A - The attribute shape accepted when inserting.
 */
export interface DatabaseSessionUpdate<A extends object = object> {
	lastVerifiedAt?: Date;
	attributes?: Partial<A>;
}

/**
 * The changes to write to a user row. Omitted fields are left untouched.
 *
 * @typeParam A - The attribute shape accepted when inserting.
 */
export interface DatabaseUserUpdate<A extends object = object> {
	attributes?: Partial<A>;
}

/**
 * A session row joined with the row of the user it belongs to.
 *
 * @typeParam A - The shape of the session attributes.
 * @typeParam UA - The shape of the user attributes.
 */
export interface DatabaseSessionWithUser<A extends object = object, UA extends object = object> {
	session: DatabaseSession<A>;
	user: DatabaseUser<UA>;
}
