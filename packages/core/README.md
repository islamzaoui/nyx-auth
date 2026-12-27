# @nyx-auth/core

[![npm version](https://img.shields.io/npm/v/@nyx-auth/core)](https://www.npmjs.com/package/@nyx-auth/core)
[![License](https://img.shields.io/npm/l/@nyx-auth/core)](https://github.com/islamzaoui/nyx-auth/blob/main/LICENSE)

Type-safe session and user management for TypeScript, on top of your own database.

- **Database sessions.** Revoke one session or all of a user's at any time.
- **Secrets are hashed.** A leaked sessions table contains no usable tokens.
- **Types come from your schema.** Session and user attributes are inferred from the adapter.
- **Nothing leaks by default.** Your app only receives the columns you choose to expose.
- **Framework agnostic.** nyx-auth never touches requests or cookies, and has no runtime dependencies.

> [!IMPORTANT]
> nyx-auth is `0.x`: the API is not stable, and minor versions can contain breaking changes. Read the [changelog](https://github.com/islamzaoui/nyx-auth/blob/main/packages/core/CHANGELOG.md) before upgrading.

## Contents

- [Installation](#installation)
- [Quick start](#quick-start)
- [Attributes and types](#attributes-and-types)
- [Sessions](#sessions)
- [Access and refresh tokens](#access-and-refresh-tokens)
- [Users](#users)
- [Error handling](#error-handling)
- [Logging](#logging)
- [Security](#security)
- [API reference](#api-reference)
- [Custom adapters](#custom-adapters)

## Installation

```bash
bun add @nyx-auth/core
# or: npm install @nyx-auth/core
```

You also need an adapter for your database:

| Adapter                                                                                                  | Databases                 |
| -------------------------------------------------------------------------------------------------------- | ------------------------- |
| [`@nyx-auth/drizzle-adapter`](https://github.com/islamzaoui/nyx-auth/tree/main/packages/drizzle-adapter) | SQLite, PostgreSQL, MySQL |
| [Your own](#custom-adapters)                                                                             | Anything else             |

The package is ESM only, and needs a runtime with the Web Crypto API available as `crypto`.

## Quick start

Create one instance and share it across your app. This example uses the Drizzle adapter, whose README covers the [table schema](https://github.com/islamzaoui/nyx-auth/tree/main/packages/drizzle-adapter#define-your-tables).

```ts
// src/lib/nyx.ts
import { type InferSession, type InferUser, Nyx } from "@nyx-auth/core";
import { sqliteAdapter } from "@nyx-auth/drizzle-adapter/sqlite";

import { db } from "./db";
import { sessions, users } from "./db/schema";

export const nyx = new Nyx({
	adapter: sqliteAdapter({ db, tables: { sessions, users } }),
	session: {
		mapSessionAttributes: (attributes) => ({
			ipAddress: attributes.ipAddress,
			userAgent: attributes.userAgent,
		}),
	},
	user: {
		mapUserAttributes: (attributes) => ({ email: attributes.email }),
	},
});

export type Session = InferSession<typeof nyx>;
export type User = InferUser<typeof nyx>;
```

Then use it in your routes. Password hashing and cookies are up to you:

```ts
// Sign up
const user = await nyx.user.create({ email, passwordHash: await hashPassword(password) });

// Sign in
const existing = await nyx.user.raw.findUnique("email", email);
if (!existing || !(await verifyPassword(existing.passwordHash, password))) {
	return; // invalid credentials
}
const { token } = await nyx.session.create(existing.id, { ipAddress, userAgent });
// Send `token` to the client in a cookie, it can't be read again

// Authenticate a request
const session = await nyx.session.validateToken(token);
if (!session) {
	return; // not signed in
}
session.user.email;

// Sign out
await nyx.session.invalidate(session.id);
```

For a complete app with cookies, CSRF protection and rate limiting, see the [Hono + Drizzle example](https://github.com/islamzaoui/nyx-auth/tree/main/examples/hono-drizzle). Read [Security](#security) before going to production.

## Attributes and types

Attributes are the columns you add to the session and user tables, such as an email or an IP address. The two mappers decide which of them your app receives:

```ts
type Session = {
	id: string;
	createdAt: Date;
	lastVerifiedAt: Date;
	ipAddress: string; // from mapSessionAttributes
	userAgent: string; // from mapSessionAttributes
	user: {
		id: string;
		email: string; // from mapUserAttributes
	};
};
```

Both mappers are **required**, so that sensitive columns like `passwordHash`, TOTP secrets or provider tokens never reach your app, or a client, by accident. Only map what your app needs.

The keys set by nyx-auth can't be returned from a mapper, which is a type error: `id` for users, and `id`, `createdAt`, `lastVerifiedAt` and `user` for sessions.

## Sessions

### Creating and validating

`create` returns the `token` to give to the client, and the session as `value`. `validateToken` returns the session and its user, or `null` if the token is malformed, unknown, wrong or expired.

```ts
const { token, value } = await nyx.session.create(userId, { ipAddress, userAgent });
const session = await nyx.session.validateToken(token);
```

### Expiration

| Options                                | A session expires                                      |
| -------------------------------------- | ------------------------------------------------------ |
| Neither (default)                      | after 10 days without activity                         |
| `inactivityTimeout`                    | after that long without activity                       |
| `absoluteTimeout`                      | that long after it was created, however much it's used |
| `inactivityTimeout`, `absoluteTimeout` | at whichever comes first                               |

```ts
import { TimeSpan } from "@nyx-auth/core";

const nyx = new Nyx({
	session: {
		inactivityTimeout: new TimeSpan(30, "d"),
		absoluteTimeout: new TimeSpan(90, "d"),
		// ...
	},
	// ...
});
```

Activity is recorded in `lastVerifiedAt`, which `validateToken` refreshes at most once per `activityCheckInterval` (1 hour by default) to avoid a write on every request.

Expiration is computed from the current options, so changing them also affects existing sessions.

### Invalidating

```ts
await nyx.session.invalidate(sessionId); // sign out
await nyx.session.invalidateAll(userId); // sign out everywhere
```

Both return `false` if there was nothing to delete.

### Cleaning up expired sessions

An expired session is only deleted when its token is used again. Remove the rest regularly, e.g. from a cron job:

```ts
const deletedCount = await nyx.session.invalidateExpiredSessions();
```

### Updating attributes

```ts
await nyx.session.updateAttributes(sessionId, { ipAddress });
```

Fields set to `undefined` are ignored. Pass `null` to clear a column. The same applies to users.

## Access and refresh tokens

By default, every request validates the session token against the database. If your database is far away or under load, or if other services need to authenticate your users, enable access tokens:

| Token         | What it is                   | Lifetime                                 | Verified with                                 |
| ------------- | ---------------------------- | ---------------------------------------- | --------------------------------------------- |
| Refresh token | The session token, unchanged | Long: the [session's](#expiration)       | `refresh` or `validateToken`, in the database |
| Access token  | A JWT holding the session    | Short: `expiresIn`, 5 minutes by default | `verifyAccessToken`, without the database     |

```ts
const nyx = new Nyx({
	session: {
		accessToken: {
			key: { secret: process.env.ACCESS_TOKEN_SECRET }, // openssl rand -base64 32
			expiresIn: new TimeSpan(5, "m"),
		},
		// ...
	},
	// ...
});
```

```ts
// Sign in
const { token: refreshToken, value } = await nyx.session.create(userId, { ipAddress, userAgent });
const accessToken = await nyx.session.createAccessToken(value);

// Authenticate a request
const session = await nyx.session.verifyAccessToken(accessToken);

// Once that returns `null`, get a new access token
const refreshed = await nyx.session.refresh(refreshToken);
if (!refreshed) {
	return; // not signed in
}
refreshed.accessToken;
refreshed.session;
```

This needs no changes to your tables or adapter. Before enabling it, know that:

- **They aren't always faster.** Verifying a JWT takes around 0.1 ms, which is more than validating a session token against a local database such as SQLite. They save time once the database is across a network.
- **Access tokens can't be revoked.** Signing out, deleting a user or changing a role only takes effect once the token expires. Use `validateToken` for sensitive actions.
- **Access tokens are readable.** They are signed, not encrypted, so their holder sees everything your mappers return.
- **Mapped attributes go through JSON.** A mapped `Date` comes back as a `string`, which the types reflect. `createdAt` and `lastVerifiedAt` stay dates.
- **Cookies are limited to about 4 KB.** Keep the mapped attributes small.
- **The refresh token isn't rotated.** It stays the same until the session ends, so store it as carefully as any session token.

### Verifying in other services

With a `secret`, anyone able to verify tokens can also create them. Use a key pair to give other services the public key only, along with an `issuer` and `audience` for them to check:

```ts
accessToken: {
	key: { algorithm: "ES256", privateKey, publicKey }, // or "EdDSA", as Web Crypto keys
	issuer: "https://auth.example.com",
	audience: "https://api.example.com",
}
```

Any JWT library can verify the result. The user id is in the `sub` claim, the session id in `sid`, and the session itself in `session`.

## Users

```ts
const user = await nyx.user.create({ email, passwordHash });

await nyx.user.get(user.id);
await nyx.user.findUnique("email", email);
await nyx.user.updateAttributes(user.id, { email: "new@example.com" });
await nyx.user.delete(user.id); // deletes their sessions too
```

### Looking up by a unique field

`findUnique` autocompletes every user field, since types can't tell which columns are unique. The adapter checks that when called: any other field throws a `NyxError` with the code `FIELD_NOT_UNIQUE`.

Values are compared by your database's rules, which are case-sensitive in SQLite and PostgreSQL, but not in MySQL by default. Normalize them the same way before storing and looking them up, e.g. by lowercasing emails.

### Reading sensitive attributes

`nyx.user.raw` skips `mapUserAttributes` and returns every stored attribute. Use it on the server when you need one, such as the password hash when signing in:

```ts
const user = await nyx.user.raw.findUnique("email", email);
user?.passwordHash;
```

Never send a raw user to a client.

## Error handling

Methods throw a `NyxError` on failure, with a typed `code`. Expected outcomes, such as an invalid token or an unknown user, are returned as `null` or `false` instead.

```ts
import { NyxError } from "@nyx-auth/core";

try {
	await nyx.user.create({ email, passwordHash });
} catch (error) {
	if (NyxError.is("USER_ALREADY_EXISTS", error)) {
		return; // the email is taken
	}
	throw error;
}
```

| Code                     | Meaning                                                                       |
| ------------------------ | ----------------------------------------------------------------------------- |
| `USER_ALREADY_EXISTS`    | Another user has one of the unique attributes, e.g. the email is taken        |
| `USER_NOT_FOUND`         | The user to create a session for does not exist                               |
| `USER_IN_USE`            | The user can't be deleted because other records still depend on it            |
| `FIELD_NOT_UNIQUE`       | `findUnique` was called with a field that is not unique, named in the `cause` |
| `ACCESS_TOKENS_DISABLED` | An access token method was called without the `session.accessToken` option    |
| `JWT_ERROR`              | `new Nyx` was given an unsuitable `accessToken.key`, `cause` is a `JWTError`  |
| `ADAPTER_ERROR`          | The adapter failed for any other reason, e.g. the database is unreachable     |
| `UNEXPECTED_ERROR`       | Something other than the adapter failed, e.g. a mapper threw                  |

The original error is available as `error.cause`. Don't send it to clients, as it can contain database internals.

## Logging

Nothing is logged by default. Pass a `logger` to see what isn't thrown. `console`, Pino, Winston and any other logger with `debug` and `warn` methods work as is:

```ts
const nyx = new Nyx({
	logger: console,
	// ...
});
```

| Level   | Logged when                                                                                    |
| ------- | ---------------------------------------------------------------------------------------------- |
| `warn`  | `validateToken` failed to refresh `lastVerifiedAt` or to delete an expired session             |
| `debug` | `validateToken` rejected a token, with the reason: malformed, not found, wrong secret, expired |
| `debug` | `verifyAccessToken` rejected a token, with the reason                                          |

Tokens and secrets are never logged. Thrown errors aren't either, so your app can handle them once. A logger that throws never affects the result.

## Security

### How tokens work

A token is `<session id>.<secret>`, with 160 random bits in the id and 260 in the secret. Only the SHA-256 hash of the secret is stored, and it is compared in constant time. The id alone is not a credential.

### What your app must do

- **Authorize with `validateToken` or `verifyAccessToken` only,** on the server and on every request. Never grant access based on a session id.
- **Store the token in an `HttpOnly`, `Secure`, `SameSite=Lax` (or `Strict`) cookie.** Never put it in `localStorage`, URLs or logs. `HttpOnly` keeps scripts from reading the token, but doesn't replace protecting against XSS.
- **Match the cookie's `Max-Age` to the session.** Use `inactivityTimeout`, and set the cookie again after each successful validation to extend it. With only `absoluteTimeout`, use that and set the cookie once, when creating the session.
- **Protect against CSRF.** nyx-auth doesn't see your requests, and `SameSite` alone doesn't cover requests from your subdomains. Never change state on `GET`, and reject other requests whose `Sec-Fetch-Site` header is missing or not `same-origin`. See the [auth book](https://auth.pilcrowonpaper.com/csrf).
- **Offer to sign out everywhere.** Call `invalidateAll` when you suspect compromise, and consider offering it after a password change.
- **Verify the user's identity before they invalidate a specific session.** Otherwise, someone with a stolen token can keep signing out the owner.
- **Delete users with `nyx.user.delete`,** which deletes their sessions first. For users deleted any other way, add `ON DELETE CASCADE` to the sessions table. Orphaned sessions never validate, but their rows stay until `invalidateExpiredSessions` removes them.

## API reference

### `new Nyx(options)`

| Option                          | Type                     | Default                                      |
| ------------------------------- | ------------------------ | -------------------------------------------- |
| `adapter`                       | `Adapter`                | (required)                                   |
| `logger`                        | `Logger`                 | (none)                                       |
| `session.mapSessionAttributes`  | `(attributes) => object` | (required)                                   |
| `session.inactivityTimeout`     | `TimeSpan`               | 10 days, or none if `absoluteTimeout` is set |
| `session.absoluteTimeout`       | `TimeSpan`               | (none)                                       |
| `session.activityCheckInterval` | `TimeSpan`               | 1 hour                                       |
| `session.accessToken.key`       | `JwtKey`                 | (required to enable access tokens)           |
| `session.accessToken.expiresIn` | `TimeSpan`               | 5 minutes                                    |
| `session.accessToken.issuer`    | `string`                 | (none)                                       |
| `session.accessToken.audience`  | `string`                 | (none)                                       |
| `user.mapUserAttributes`        | `(attributes) => object` | (required)                                   |
| `user.createId`                 | `() => string`           | `crypto.randomUUID()`                        |

The constructor throws unless every time span is greater than zero and `activityCheckInterval` < `inactivityTimeout` < `absoluteTimeout`, for those that are set. With `accessToken`, `expiresIn` must be at least one second and less than both timeouts, and a `secret` at least 32 bytes.

### `nyx.session`

| Method                                    | Returns                                          |
| ----------------------------------------- | ------------------------------------------------ |
| `create(userId, attributes)`              | `{ token, value: NyxSession }`                   |
| `validateToken(token)`                    | `NyxSession` or `null`                           |
| `createAccessToken(session)`              | `string`                                         |
| `verifyAccessToken(accessToken)`          | `AccessTokenSession` or `null`                   |
| `refresh(token)`                          | `{ accessToken, session: NyxSession }` or `null` |
| `invalidate(sessionId)`                   | `boolean` (deleted?)                             |
| `invalidateAll(userId)`                   | `boolean` (deleted any?)                         |
| `invalidateExpiredSessions()`             | `number` (deleted count)                         |
| `updateAttributes(sessionId, attributes)` | `void`                                           |

### `nyx.user`

| Method                                 | Returns             |
| -------------------------------------- | ------------------- |
| `create(attributes)`                   | `NyxUser`           |
| `get(userId)`                          | `NyxUser` or `null` |
| `findUnique(field, value)`             | `NyxUser` or `null` |
| `updateAttributes(userId, attributes)` | `void`              |
| `delete(userId)`                       | `void`              |
| `raw.get(userId)`                      | raw user or `null`  |
| `raw.findUnique(field, value)`         | raw user or `null`  |

### `TimeSpan`

`new TimeSpan(value, unit)`, where `unit` is `"ms"`, `"s"`, `"m"` (minutes), `"h"`, `"d"` or `"w"`.

| Method                    | Returns                                                 |
| ------------------------- | ------------------------------------------------------- |
| `milliseconds()`          | `number`                                                |
| `seconds()`               | `number`, e.g. for a cookie's `Max-Age`                 |
| `toDate()`                | `Date`, that far from now                               |
| `elapsedSince(from, now)` | `boolean`, whether it has elapsed between the two dates |

### Types

| Type                                  | Description                                                      |
| ------------------------------------- | ---------------------------------------------------------------- |
| `InferSession<typeof nyx>`            | The session returned by `validateToken`                          |
| `InferAccessTokenSession<typeof nyx>` | The session returned by `verifyAccessToken`                      |
| `InferUser<typeof nyx>`               | The user returned by `nyx.user`, same as `Session["user"]`       |
| `InferRawUser<typeof nyx>`            | The user returned by `nyx.user.raw`, with every stored attribute |

## Custom adapters

Implement the `Adapter` interface to support another database. Type it with the attributes it stores, and `Nyx` infers the rest:

```ts
import type { Adapter, Attributes } from "@nyx-auth/core";

type SessionAttributes = Attributes<{ ipAddress: string | null }>;
type UserAttributes = Attributes<{ email: string; passwordHash: string }>;

class MyAdapter implements Adapter<SessionAttributes, UserAttributes> {
	// ...
}
```

`Attributes<Select, Insert>` takes a second type when inserting differs from reading, e.g. for columns with defaults.

| Method                                  | Returns                       |
| --------------------------------------- | ----------------------------- |
| `insertSession(session)`                | `DatabaseSession`             |
| `findSessionWithUserById(sessionId)`    | `{ session, user }` or `null` |
| `updateSessionbyId(sessionId, session)` | `void`                        |
| `deleteSessionById(sessionId)`          | `boolean` (deleted?)          |
| `deleteSessionsByUserId(userId)`        | `boolean` (deleted any?)      |
| `deleteExpiredSessions(cutoffs)`        | `number` (deleted count)      |
| `insertUser(user)`                      | `DatabaseUser`                |
| `findUserById(userId)`                  | `DatabaseUser` or `null`      |
| `findUserByUnique(field, value)`        | `DatabaseUser` or `null`      |
| `updateUserbyId(userId, user)`          | `void`                        |
| `deleteUserById(userId)`                | `void`                        |

Rows separate the base columns from your attributes:

```ts
interface DatabaseSession<A> {
	id: string;
	userId: string;
	secretHash: Uint8Array;
	createdAt: Date;
	lastVerifiedAt: Date;
	attributes: A;
}

interface DatabaseUser<A> {
	id: string;
	attributes: A;
}
```

An adapter must follow these rules:

- **Store ids as given,** and `secretHash` as binary.
- **Leave omitted fields untouched** when updating.
- **Return `null` from `findSessionWithUserById` if the user is missing.** Fetch both in a single query, as it runs on every validation.
- **Delete sessions at or before a cutoff** in `deleteExpiredSessions`. It receives `{ lastVerifiedAt?: Date, createdAt?: Date }`: match either one, and ignore those that are not set.
- **Reject fields that aren't unique** in `findUserByUnique`. `field` is `id` or the name of an attribute.
- **Throw an `AdapterError` on failure,** never return it. nyx-auth translates its `code` into the `NyxError` your app receives.

```ts
import { AdapterError } from "@nyx-auth/core";

throw new AdapterError({ operation: "insertUser", code: "UNIQUE_VIOLATION", cause: error });
```

| `AdapterError` code     | Throw it when                                     |
| ----------------------- | ------------------------------------------------- |
| `UNIQUE_VIOLATION`      | A unique column already holds the value           |
| `FOREIGN_KEY_VIOLATION` | A referenced row doesn't exist or is still in use |
| `FIELD_NOT_UNIQUE`      | The field of a unique lookup isn't unique         |
| `DATABASE_ERROR`        | Anything else failed (default)                    |

## Acknowledgements

nyx-auth implements the session design of Lucia's [`auth_session.ts`](https://github.com/lucia-auth/lucia/blob/main/code/auth_session.ts), behind an adapter-based API inspired by [Lucia v3](https://github.com/lucia-auth/lucia/tree/v3). Its JWT checks follow those of [jose](https://github.com/panva/jose).

## License

[MIT](https://github.com/islamzaoui/nyx-auth/blob/main/LICENSE)
