import type { Database } from "./database/client";
import type { DatabaseTable } from "./database/tables";
import type { DatabaseClient } from "./database/types";
import type { SessionColumns, UserColumns } from "./models";

/** Not a possible column name for most apps, as it is returned along with the session's own columns. */
const sessionRelations = { $user: { type: "one", table: "users", column: "userId", references: "id" } } as const;

type StoreTables = {
	sessions: DatabaseTable<"sessions", SessionColumns, SessionColumns, typeof sessionRelations>;
	users: DatabaseTable<"users", UserColumns>;
};

/**
 * The queries of the session and user APIs. Rows also have the attributes,
 * which are only typed by those APIs.
 */
export type Store = DatabaseClient<StoreTables>;

export function createStore(database: Database): Store {
	return database.client<StoreTables>(
		{ sessions: { name: "sessions", relations: sessionRelations }, users: { name: "users" } },
		// Attributes can come from an object with more properties
		{ ignoreUnknownData: true }
	);
}

/** The attributes of a session row: every column except those managed by nyx-auth. */
export function sessionAttributes<Select extends object>(row: SessionColumns): Select {
	const { id, userId, secretHash, createdAt, lastVerifiedAt, ...attributes } = row;
	return attributes as Select;
}

/** The attributes of a user row: every column except those managed by nyx-auth. */
export function userAttributes<Select extends object>(row: UserColumns): Select {
	const { id, ...attributes } = row;
	return attributes as Select;
}
