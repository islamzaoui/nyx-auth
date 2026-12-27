import { expect } from "bun:test";
import type { Adapter, AdapterTable, Attributes, Nyx, SessionColumns, UserColumns } from "../../src";
import { MemoryTables } from "./memory-tables";

export type Attrs = Record<string, unknown>;
export type SessionAttrs = { ipAddress: unknown };
export type UserAttrs = { email: unknown };
export type TestNyx = Nyx<MockAdapter, SessionAttrs, UserAttrs>;

type SessionRow = SessionColumns & { attributes: Attrs };
type UserRow = UserColumns & { attributes: Attrs };

/**
 * Asserts that a nyx-auth result is not null, and narrows its type.
 */
export function expectResult<T>(result: T): NonNullable<T> {
	expect(result).not.toBeNull();
	return result as NonNullable<T>;
}

/** Stores sessions and users in memory. Attributes that are not columns here are ignored. */
export class MockAdapter extends MemoryTables<"sessions" | "users"> implements Adapter {
	declare readonly tables: {
		sessions: AdapterTable<Attributes<SessionColumns & Attrs>>;
		users: AdapterTable<Attributes<UserColumns & Attrs>>;
	};

	constructor(options?: { sessions?: SessionRow[]; users?: UserRow[] }) {
		const base = { id: undefined, userId: undefined, secretHash: undefined, createdAt: undefined, lastVerifiedAt: undefined };
		super({
			sessions: {
				defaults: { ...base, ipAddress: undefined, deviceName: undefined, organizationId: undefined, role: undefined },
				uniqueKeys: [["id"]],
			},
			users: {
				defaults: { id: undefined, email: undefined, passwordHash: undefined, name: undefined, emailVerified: undefined, role: undefined },
				uniqueKeys: [["id"], ["email"]],
			},
		});
		for (const { attributes, ...columns } of options?.sessions ?? []) this.rows.sessions.push({ ...attributes, ...columns });
		for (const { attributes, ...columns } of options?.users ?? []) this.rows.users.push({ ...attributes, ...columns });
	}

	/** The stored sessions by id, with their attributes apart. */
	get sessions(): Map<string, SessionRow> {
		return new Map(
			this.rows.sessions.map((row) => {
				const { id, userId, secretHash, createdAt, lastVerifiedAt, ...attributes } = row as unknown as SessionColumns & Attrs;
				return [id, { id, userId, secretHash, createdAt, lastVerifiedAt, attributes: withoutUndefined(attributes) }];
			})
		);
	}

	/** The stored users by id, with their attributes apart. */
	get users(): Map<string, UserRow> {
		return new Map(
			this.rows.users.map((row) => {
				const { id, ...attributes } = row as unknown as UserColumns & Attrs;
				return [id, { id, attributes: withoutUndefined(attributes) }];
			})
		);
	}

	async insertSession({ attributes, ...columns }: SessionRow): Promise<void> {
		await this.tables.sessions.insert({ ...attributes, ...columns });
	}

	async insertUser({ attributes, ...columns }: UserRow): Promise<void> {
		await this.tables.users.insert({ ...attributes, ...columns });
	}
}

function withoutUndefined(row: Attrs): Attrs {
	return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
}
