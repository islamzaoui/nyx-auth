import { expect } from "bun:test";
import type { Adapter, Attributes, DatabaseSession, DatabaseUser, Nyx } from "../../src";

export type Attrs = Record<string, unknown>;
export type SessionAttrs = { ipAddress: unknown };
export type UserAttrs = { email: unknown };
type MockSessionAttributes = Attributes<Attrs, Attrs>;
type MockUserAttributes = Attributes<Attrs, Attrs>;
export type TestNyx = Nyx<MockAdapter, SessionAttrs, UserAttrs>;

/**
 * Asserts that a nyx-auth result is not null, and narrows the type to the
 * success value.
 */
export function expectResult<T>(result: T): NonNullable<T> {
	expect(result).not.toBeNull();
	return result as NonNullable<T>;
}

type AdapterOperation =
	| "insertSession"
	| "updateSessionById"
	| "deleteSessionById"
	| "deleteSessionsByUserId"
	| "deleteExpiredSessions"
	| "findSessionsByUserId"
	| "insertUser"
	| "findUserById"
	| "findUserByUniqueAttribute"
	| "updateUserById"
	| "deleteUserById"
	| "findSessionWithUserById";

export class MockAdapter implements Adapter<MockSessionAttributes, MockUserAttributes> {
	sessions = new Map<string, DatabaseSession<Attrs>>();
	users = new Map<string, DatabaseUser<Attrs>>();
	calls: AdapterOperation[] = [];
	private failures = new Set<AdapterOperation>();

	constructor(options?: { sessions?: DatabaseSession<Attrs>[]; users?: DatabaseUser<Attrs>[] }) {
		for (const session of options?.sessions ?? []) this.sessions.set(session.id, session);
		for (const user of options?.users ?? []) this.users.set(user.id, user);
	}

	fail(operation: AdapterOperation) {
		this.failures.add(operation);
	}

	clearFailures() {
		this.failures.clear();
	}

	private guard(operation: AdapterOperation): void {
		this.calls.push(operation);
		if (this.failures.has(operation)) {
			throw new Error(`mock failure for ${operation}`);
		}
	}

	async insertSession(session: DatabaseSession<Attrs>): Promise<DatabaseSession<Attrs>> {
		this.guard("insertSession");
		this.sessions.set(session.id, { ...session, attributes: { ...session.attributes } });
		return session;
	}

	async updateSessionById(
		userId: string,
		sessionId: string,
		session: Partial<Omit<DatabaseSession<Partial<Attrs>>, "id" | "userId">>
	): Promise<boolean> {
		this.guard("updateSessionById");
		const existing = this.sessions.get(sessionId);
		if (!existing || existing.userId !== userId) return false;
		const { attributes: patchAttributes, ...patchBase } = session;
		if (Object.keys(patchBase).length === 0 && Object.keys(patchAttributes ?? {}).length === 0) return false;
		this.sessions.set(sessionId, {
			...existing,
			...patchBase,
			attributes: { ...existing.attributes, ...(patchAttributes ?? {}) },
		});
		return true;
	}

	async deleteSessionById(userId: string, sessionId: string): Promise<boolean> {
		this.guard("deleteSessionById");
		const session = this.sessions.get(sessionId);
		if (!session || session.userId !== userId) return false;
		return this.sessions.delete(sessionId);
	}

	async deleteSessionsByUserId(userId: string): Promise<boolean> {
		this.guard("deleteSessionsByUserId");
		let deleted = false;
		for (const [id, session] of this.sessions) {
			if (session.userId === userId) {
				this.sessions.delete(id);
				deleted = true;
			}
		}
		return deleted;
	}

	async deleteExpiredSessions(olderThan: Date): Promise<number> {
		this.guard("deleteExpiredSessions");
		let count = 0;
		for (const [id, session] of this.sessions) {
			if (session.lastVerifiedAt.getTime() <= olderThan.getTime()) {
				this.sessions.delete(id);
				count++;
			}
		}
		return count;
	}

	async findSessionsByUserId(userId: string): Promise<DatabaseSession<Attrs>[]> {
		this.guard("findSessionsByUserId");
		return [...this.sessions.values()].filter((session) => session.userId === userId);
	}

	async insertUser(user: DatabaseUser<Attrs>): Promise<DatabaseUser<Attrs>> {
		this.guard("insertUser");
		this.users.set(user.id, { ...user, attributes: { ...user.attributes } });
		return user;
	}

	async findUserById(userId: string): Promise<DatabaseUser<Attrs> | null> {
		this.guard("findUserById");
		return this.users.get(userId) ?? null;
	}

	async findUserByUniqueAttribute(key: string, value: unknown): Promise<DatabaseUser<Attrs> | null> {
		this.guard("findUserByUniqueAttribute");
		if (key === "id") return this.users.get(value as string) ?? null;
		for (const user of this.users.values()) {
			if (user.attributes[key] === value) return user;
		}
		return null;
	}

	async updateUserById(userId: string, user: Partial<Omit<DatabaseUser<Partial<Attrs>>, "id">>): Promise<void> {
		this.guard("updateUserById");
		const existing = this.users.get(userId);
		if (existing) {
			const { attributes: patchAttributes, ...patchBase } = user;
			this.users.set(userId, {
				...existing,
				...patchBase,
				attributes: { ...existing.attributes, ...(patchAttributes ?? {}) },
			});
		}
	}

	async deleteUserById(userId: string): Promise<void> {
		this.guard("deleteUserById");
		this.users.delete(userId);
	}

	async findSessionWithUserById(sessionId: string): Promise<{ session: DatabaseSession<Attrs>; user: DatabaseUser<Attrs> } | null> {
		this.guard("findSessionWithUserById");
		const session = this.sessions.get(sessionId);
		if (!session) return null;
		const user = this.users.get(session.userId);
		if (!user) return null;
		return { session, user };
	}
}
