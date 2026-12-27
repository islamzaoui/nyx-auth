import type { UserColumns } from "../adapter/models";
import { userAttributes } from "../adapter/store";
import type { NyxUser } from "../types";

/** Builds the public user. The base fields are spread last so mapped attributes can never override them. */
export function toNyxUser<Select extends object, UserAttrs extends object>(
	user: UserColumns,
	mapUserAttributes: (attributes: Select) => UserAttrs
): NyxUser<UserAttrs> {
	return { ...mapUserAttributes(userAttributes<Select>(user)), id: user.id };
}
