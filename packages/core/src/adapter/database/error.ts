import type { AdapterErrorCode } from "../error";

/** A query that was called with wrong arguments. The client makes it the `cause` of an `AdapterError`. */
export class InvalidQuery extends Error {
	override readonly name = "InvalidQuery";
	readonly code: AdapterErrorCode;

	constructor(message: string, code: "INVALID_QUERY" | "FIELD_NOT_UNIQUE" = "INVALID_QUERY") {
		super(message);
		this.code = code;
	}
}
