import type { DatabaseUser } from "../adapter/models";
import type { NyxUser } from "../types";

/** Builds the public user. The base fields are spread last so mapped attributes can never override them. */
export function toNyxUser<Select extends object, UserAttrs extends object>(
	user: DatabaseUser<Select>,
	mapUserAttributes: (attributes: Select) => UserAttrs
): NyxUser<UserAttrs> {
	return { ...mapUserAttributes(user.attributes), id: user.id };
}
