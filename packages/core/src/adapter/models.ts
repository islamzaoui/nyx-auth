/**
 * Describes the two shapes of the rows of a table: how they are stored
 * (`select`) and how they are provided when inserting (`insert`).
 *
 * @typeParam Select - The shape read from the database.
 * @typeParam Insert - The shape accepted when inserting. Defaults to `Select`.
 */
export type Attributes<Select extends object = object, Insert extends object = Select> = {
	select: Select;
	insert: Insert;
};

/** The columns every sessions table must have. The others are attributes. */
export interface SessionColumns {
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
}

/** The columns every users table must have. The others are attributes. */
export interface UserColumns {
	/** The user id. */
	id: string;
}
