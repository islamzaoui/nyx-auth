import { expect } from "bun:test";
import type {
	Adapter,
	Attributes,
	DatabaseSession,
	DatabaseSessionUpdate,
	DatabaseSessionWithUser,
	DatabaseUser,
	DatabaseUserUpdate,
	Nyx,
	SessionExpiryCutoffs,
} from "../../src";
import { AdapterError } from "../../src";

export type Attrs = Record<string, unknown>;
export type SessionAttrs = { ipAddress: unknown };
export type UserAttrs = { email: unknown };
export type TestNyx = Nyx<MockAdapter, SessionAttrs, UserAttrs>;

/**
 * Asserts that a nyx-auth result is not null, and narrows its type.
 */
export function expectResult<T>(result: T): NonNullable<T> {
	expect(result).not.toBeNull();
	return result as NonNullable<T>;
}

type AdapterOperation =
	| "insertSession"
	| "updateSessionbyId"
	| "deleteSessionById"
	| "deleteSessionsByUserId"
	| "deleteExpiredSessions"
	| "insertUser"
	| "findUserById"
	| "findUserByUnique"
	| "updateUserbyId"
	| "deleteUserById"
	| "findSessionWithUserById";

export class MockAdapter implements Adapter<Attributes<Attrs>, Attributes<Attrs>> {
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

	private guard(operation: AdapterOperation): Promise<void> {
		this.calls.push(operation);
		if (this.failures.has(operation)) {
			return Promise.reject(new AdapterError({ operation, cause: new Error(`mock failure for ${operation}`) }));
		}
		return Promise.resolve();
	}

	async insertSession(session: DatabaseSession<Attrs>): Promise<DatabaseSession<Attrs>> {
		await this.guard("insertSession");
		this.sessions.set(session.id, { ...session, attributes: { ...session.attributes } });
		return session;
	}

	async updateSessionbyId(sessionId: string, session: DatabaseSessionUpdate<Attrs>): Promise<void> {
		await this.guard("updateSessionbyId");
		const existing = this.sessions.get(sessionId);
		if (existing) {
			const { attributes: patchAttributes, ...patchBase } = session;
			this.sessions.set(sessionId, {
				...existing,
				...patchBase,
				attributes: { ...existing.attributes, ...patchAttributes },
			});
		}
	}

	async deleteSessionById(sessionId: string): Promise<boolean> {
		await this.guard("deleteSessionById");
		return this.sessions.delete(sessionId);
	}

	async deleteSessionsByUserId(userId: string): Promise<boolean> {
		await this.guard("deleteSessionsByUserId");
		let deleted = false;
		for (const [id, session] of this.sessions) {
			if (session.userId === userId) {
				this.sessions.delete(id);
				deleted = true;
			}
		}
		return deleted;
	}

	async deleteExpiredSessions(cutoffs: SessionExpiryCutoffs): Promise<number> {
		await this.guard("deleteExpiredSessions");
		let count = 0;
		for (const [id, session] of this.sessions) {
			const { lastVerifiedAt, createdAt } = cutoffs;
			if ((lastVerifiedAt && session.lastVerifiedAt <= lastVerifiedAt) || (createdAt && session.createdAt <= createdAt)) {
				this.sessions.delete(id);
				count++;
			}
		}
		return count;
	}

	async insertUser(user: DatabaseUser<Attrs>): Promise<DatabaseUser<Attrs>> {
		await this.guard("insertUser");
		this.users.set(user.id, { ...user, attributes: { ...user.attributes } });
		return user;
	}

	async findUserById(userId: string): Promise<DatabaseUser<Attrs> | null> {
		await this.guard("findUserById");
		return this.users.get(userId) ?? null;
	}

	async findUserByUnique(field: string, value: unknown): Promise<DatabaseUser<Attrs> | null> {
		await this.guard("findUserByUnique");
		if (field !== "id" && field !== "email") {
			throw new AdapterError({ operation: "findUserByUnique", code: "FIELD_NOT_UNIQUE", cause: new Error(`${field} is not unique`) });
		}
		for (const user of this.users.values()) {
			if ((field === "id" ? user.id : user.attributes.email) === value) return user;
		}
		return null;
	}

	async updateUserbyId(userId: string, user: DatabaseUserUpdate<Attrs>): Promise<void> {
		await this.guard("updateUserbyId");
		const existing = this.users.get(userId);
		if (existing) {
			const { attributes: patchAttributes, ...patchBase } = user;
			this.users.set(userId, {
				...existing,
				...patchBase,
				attributes: { ...existing.attributes, ...patchAttributes },
			});
		}
	}

	async deleteUserById(userId: string): Promise<void> {
		await this.guard("deleteUserById");
		this.users.delete(userId);
	}

	async findSessionWithUserById(sessionId: string): Promise<DatabaseSessionWithUser<Attrs, Attrs> | null> {
		await this.guard("findSessionWithUserById");
		const session = this.sessions.get(sessionId);
		if (!session) return null;
		const user = this.users.get(session.userId);
		if (!user) return null;
		return { session, user };
	}
}
