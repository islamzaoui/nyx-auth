import type { Adapter, Attributes, SessionColumns, UserColumns } from "../../../src";
import { MemoryTables } from "../../utils/memory-tables";

export type UserRow = { email: string; username: string | null; passwordHash: string | null; age: number };
export type TestAdapter = Adapter<{ sessions: Attributes<SessionColumns & { ipAddress: string }>; users: Attributes<UserColumns & UserRow> }>;

/** Stores users in memory. `email` and `username` are unique. */
export function memoryAdapter(): TestAdapter {
	const { tables } = new MemoryTables({
		sessions: { defaults: {}, uniqueKeys: [["id"]] },
		users: { defaults: { id: null, email: null, username: null, passwordHash: null, age: 0 }, uniqueKeys: [["id"], ["email"], ["username"]] },
	});
	// The rows are not typed in memory
	return { tables: tables as unknown as TestAdapter["tables"] };
}
