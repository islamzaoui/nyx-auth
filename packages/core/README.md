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
- [Transactions](#transactions)
- [Plugins](#plugins)
- [Error handling](#error-handling)
- [Logging](#logging)
- [Security](#security)
- [API reference](#api-reference)
- [Custom adapters](#custom-adapters)
- [Custom plugins](#custom-plugins)

## Installation

```bash
bun add @nyx-auth/core
# or: npm install @nyx-auth/core
```

You also need an adapter for your database:

| Adapter                                                                                                  | Databases                 |
| -------------------------------------------------------------------------------------------------------- | ------------------------- |
| [`@nyx-auth/adapter-drizzle`](https://github.com/islamzaoui/nyx-auth/tree/main/packages/adapter-drizzle) | SQLite, PostgreSQL, MySQL |
| [Your own](#custom-adapters)                                                                             | Anything else             |

The package is ESM only, and needs a runtime with the Web Crypto API available as `crypto`.

## Quick start

Create one instance and share it across your app. This example uses the Drizzle adapter, whose README covers the [table schema](https://github.com/islamzaoui/nyx-auth/tree/main/packages/adapter-drizzle#define-your-tables).

```ts
// src/lib/nyx.ts
import { type InferSession, type InferUser, Nyx } from "@nyx-auth/core";
import { sqliteAdapter } from "@nyx-auth/adapter-drizzle/sqlite";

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

Then use it in your routes. Cookies are up to you, and so is password hashing unless you use the [password plugin](#plugins):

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

`findUnique` autocompletes every user field, since types can't tell which columns are unique. nyx-auth checks that when called: any other field throws a `NyxError` with the code `FIELD_NOT_UNIQUE`.

Values are compared by your database's rules, which are case-sensitive in SQLite and PostgreSQL, but not in MySQL by default. Normalize them the same way before storing and looking them up, e.g. by lowercasing emails.

You can do that when validating your input, e.g. with Zod, or let nyx-auth do it everywhere with the optional `normalize`:

```ts
const nyx = new Nyx({
	user: {
		normalize: { email: (email) => email.trim().toLowerCase() },
		// ...
	},
	// ...
});
```

It applies to `create`, `updateAttributes`, `findUnique`, `raw.findUnique` and plugins, and skips `null`. Before adding it to an existing app, update the stored values to match, or those users won't be found. Rate limits keyed by what the user typed need the same normalization.

### Reading sensitive attributes

`nyx.user.raw` skips `mapUserAttributes` and returns every stored attribute. Use it on the server when you need one, such as the password hash when signing in:

```ts
const user = await nyx.user.raw.findUnique("email", email);
user?.passwordHash;
```

Never send a raw user to a client.

## Transactions

`nyx.transaction` saves everything done with `tx`, or nothing if the callback throws. `tx` has the same `user`, `session` and `auth` as `nyx`:

```ts
const { token } = await nyx.transaction(async (tx) => {
	const user = await tx.user.create({ email, passwordHash });
	return tx.session.create(user.id, { ipAddress, userAgent });
});
```

- **Only use `tx` in the callback.** `nyx` isn't part of the transaction, and may have to wait for it forever if the database has a single connection.
- **The callback can run more than once,** as it starts over if concurrent changes got in the way. Do anything that can't be repeated, such as sending an email, after the transaction.
- **Let failed queries end it.** In PostgreSQL, a failed query undoes the whole transaction, so it throws even if the callback handles the error. Check first instead, e.g. with `tx.user.findUnique`, or handle the error outside.

This works with every database. Those without transactions have weaker guarantees, see [the adapter's README](https://github.com/islamzaoui/nyx-auth/tree/main/packages/adapter-drizzle#transactions).

## Plugins

Plugins add APIs under `nyx.auth`, such as ways to sign in. Their types are inferred, and a plugin whose columns are missing from your tables is a type error.

They are exported from `@nyx-auth/core/plugins`, and bundlers only include the ones you import:

| Plugin                                                                                                      | Adds                                                               |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [`password`](https://github.com/islamzaoui/nyx-auth/blob/main/packages/core/src/plugins/password/README.md) | Sign-in with a password and an email, username or other identifier |

```ts
import { password } from "@nyx-auth/core/plugins";

const nyx = new Nyx({
	plugins: [password({ identifiers: ["email"], hashField: "passwordHash" })],
	// ...
});

const verified = await nyx.auth.password.verify("email", email, input);
if (!verified) {
	return; // invalid credentials
}
const { token } = await nyx.session.create(verified.userId, { ipAddress, userAgent });
```

Plugins never create users or sessions. They tell you who the user is, so you can check anything else, such as a second factor, before creating the session.

To write your own, see [Custom plugins](#custom-plugins).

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

| Code                     | Meaning                                                                        |
| ------------------------ | ------------------------------------------------------------------------------ |
| `USER_ALREADY_EXISTS`    | Another user has one of the unique attributes, e.g. the email is taken         |
| `USER_NOT_FOUND`         | The user to create a session for does not exist                                |
| `USER_IN_USE`            | The user can't be deleted because other records still depend on it             |
| `FIELD_NOT_UNIQUE`       | A user or row was looked up by a field that isn't unique, named in the `cause` |
| `ACCESS_TOKENS_DISABLED` | An access token method was called without the `session.accessToken` option     |
| `JWT_ERROR`              | `new Nyx` was given an unsuitable `accessToken.key`, `cause` is a `JWTError`   |
| `PLUGIN_ERROR`           | A plugin failed, `cause` is a `NyxPluginError` with its `plugin` and `code`    |
| `ADAPTER_ERROR`          | The adapter failed for any other reason, e.g. the database is unreachable      |
| `UNEXPECTED_ERROR`       | Something other than the adapter failed, e.g. a mapper threw                   |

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
| `warn`  | A change could not be undone after an error, with a database that has no transactions          |
| `debug` | `validateToken` rejected a token, with the reason: malformed, not found, wrong secret, expired |
| `debug` | `verifyAccessToken` rejected a token, with the reason                                          |
| `debug` | The password plugin rejected a password, with the reason                                       |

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
| `plugins`                       | `NyxPlugin[]`            | `[]`                                         |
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
| `user.normalize`                | `{ [attribute]: fn }`    | (none)                                       |

The constructor throws unless every time span is greater than zero and `activityCheckInterval` < `inactivityTimeout` < `absoluteTimeout`, for those that are set. With `accessToken`, `expiresIn` must be at least one second and less than both timeouts, and a `secret` at least 32 bytes. It throws a `NyxError` with the code `PLUGIN_ERROR` if two plugins have the same id (`DUPLICATE_ID` in the `cause`), or if a plugin's table is missing from the adapter (`MISSING_TABLE`) or is `users` or `sessions` (`RESERVED_TABLE`).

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

Implement the `Adapter` interface to support another database. It only has simple operations on tables: nyx-auth builds sessions, users and plugins on top of them, and checks every argument first.

Type it with the rows of your tables, and `Nyx` infers the rest:

```ts
import type { Adapter, Attributes, SessionColumns, UserColumns } from "@nyx-auth/core";

type Tables = {
	sessions: Attributes<SessionColumns & { ipAddress: string | null }>;
	users: Attributes<UserColumns & { email: string; passwordHash: string }>;
};

export const adapter: Adapter<Tables> = {
	tables: { sessions: createTable("sessions"), users: createTable("users") },
	transaction: (run) => {
		// ...
	},
};
```

`Attributes<Select, Insert>` takes a second type when inserting differs from reading, e.g. for columns with defaults. Add any other table that [plugins](#plugins-with-their-own-tables) need.

Each table is an `AdapterTable`:

| Method                                                    | Returns                                          |
| --------------------------------------------------------- | ------------------------------------------------ |
| `describe()`                                              | The names of its `columns`, and its `uniqueKeys` |
| `find({ where, columns, joins, orderBy, limit, offset })` | The matching rows, with the given columns        |
| `count(where)`                                            | `number`                                         |
| `insert(row)`                                             | The stored row                                   |
| `insertMany(rows)`                                        | `void`                                           |
| `update(where, values)`                                   | `number` of rows that matched                    |
| `delete(where)`                                           | `number` of rows deleted                         |

The adapter itself can also have:

- **`transaction(run)`** calls `run` with the same tables, and saves or undoes their changes. Without it, nyx-auth undoes the changes itself, one by one.
- **`maxParameters`** is how many parameters a statement can have, `999` by default. Larger ones are split.

An adapter must follow these rules:

- **Store values as given,** with `secretHash` as binary and dates to the millisecond.
- **Fetch `joins` in the same query,** as with a `LEFT JOIN`. `validateToken` reads the session and its user this way.
- **Throw an `AdapterError` on failure,** never return it. nyx-auth translates its `code` into the `NyxError` your app receives.

```ts
import { AdapterError } from "@nyx-auth/core";

throw new AdapterError({ operation: "users.insert", code: "UNIQUE_VIOLATION", cause: error });
```

| `AdapterError` code     | Throw it when                                              |
| ----------------------- | ---------------------------------------------------------- |
| `UNIQUE_VIOLATION`      | A unique column already holds the value                    |
| `FOREIGN_KEY_VIOLATION` | A referenced row doesn't exist or is still in use          |
| `CONFLICT`              | Concurrent changes got in the way, even after trying again |
| `DATABASE_ERROR`        | Anything else failed (default)                             |

## Custom plugins

A plugin has an `id`, which is its key in `nyx.auth`, and an `init` function that returns its API. Export a function that returns it, with an explicit `NyxPlugin<Id, API, Requires>` return type, so that apps never have to pass types. Export the types it uses too, or apps that generate declarations get an error:

```ts
import type { NyxPlugin } from "@nyx-auth/core";

export interface OrganizationAPI {
	activate(sessionId: string, organizationId: string): Promise<void>;
}

export function organization(): NyxPlugin<"organization", OrganizationAPI, { session: { organizationId: string | null } }> {
	return {
		id: "organization",
		init: (ctx) => ({
			async activate(sessionId, organizationId) {
				await ctx.session.updateAttributes(sessionId, { organizationId });
			},
		}),
	};
}
```

```ts
const nyx = new Nyx({ plugins: [organization()] /* ... */ });

await nyx.auth.organization.activate(session.id, organizationId);
```

`Requires` lists what the plugin needs: columns of the `user` and `session` tables, and [`tables`](#plugins-with-their-own-tables) of its own. Apps without them get a type error, and they are typed in `ctx`:

| `ctx`                                                                                       | Same as in                                                 |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `user.raw.get`, `user.raw.findUnique`, `user.updateAttributes`                              | `nyx.user`                                                 |
| `session.validateToken`, `session.updateAttributes`, `session.invalidate`, `.invalidateAll` | `nyx.session`                                              |
| `logger`                                                                                    | the `logger` option                                        |
| `db`                                                                                        | [your tables](#plugins-with-their-own-tables)              |
| `transaction`                                                                               | `nyx.transaction`, where `tx` has everything in this table |

A plugin should follow these rules:

- **Return `{ userId }` or `null`** when it proves who the user is, and leave creating the session to the app.
- **Keep state outside of `init`,** in the function that creates the plugin. `init` runs again for each `nyx.transaction` that uses the plugin.
- **Take the names of its tables as options,** so that apps can choose them.
- **Never return or log secrets,** including raw users, which hold every stored attribute.
- **Return expected outcomes, throw failures.** Let the errors of `ctx` through, and wrap your own:

```ts
import { NyxError, NyxPluginError } from "@nyx-auth/core";

throw new NyxError({ code: "PLUGIN_ERROR", cause: new NyxPluginError({ plugin: "organization", code: "STORE_FAILED", cause: error }) });
```

### Plugins with their own tables

Apps pass any table to their adapter, next to `sessions` and `users`, and tell the plugin its name:

```ts
const nyx = new Nyx({
	adapter: sqliteAdapter({ db, tables: { sessions, users, accounts } }),
	plugins: [linkedAccounts({ table: "accounts" })],
	// ...
});
```

The plugin declares its tables, under the names it gives them, and queries them with `ctx.db`:

```ts
import type { NyxPlugin, DatabaseTable } from "@nyx-auth/core";

export type AccountsTable<Name extends string> = DatabaseTable<
	Name, // in the adapter
	{ userId: string }, // the columns it reads
	{ provider: string; providerAccountId: string; userId: string } // the columns it writes
>;

export interface LinkedAccountsAPI {
	link(userId: string, provider: string, providerAccountId: string): Promise<void>;
	count(userId: string): Promise<number>;
}

export function linkedAccounts<const Name extends string>(options: {
	table: Name;
}): NyxPlugin<"linkedAccounts", LinkedAccountsAPI, { tables: { accounts: AccountsTable<Name> } }> {
	return {
		id: "linkedAccounts",
		tables: { accounts: { name: options.table } },
		init: ({ db }) => ({
			async link(userId, provider, providerAccountId) {
				await db.accounts.create({ data: { userId, provider, providerAccountId } });
			},
			count: (userId) => db.accounts.count({ where: { userId } }),
		}),
	};
}
```

It is a type error if the table is missing, lacks one of these columns, or requires others when inserting.

### Querying tables

`ctx.db` follows the API of Prisma, and works the same with every adapter. nyx-auth uses it for its own sessions and users too.

| Method                                     | Returns                                          |
| ------------------------------------------ | ------------------------------------------------ |
| `findUnique({ where })`                    | The row with that unique key, or `null`          |
| `findFirst({ where, orderBy, skip })`      | The first match, or `null`                       |
| `findMany({ where, orderBy, take, skip })` | Every match                                      |
| `count({ where })`                         | `number`                                         |
| `create({ data })`                         | The row                                          |
| `createMany({ data: [...] })`              | `{ count }`, for any number of rows, all or none |
| `update({ where, data })`                  | The updated row with that unique key, or `null`  |
| `updateMany({ where, data })`              | `{ count }`                                      |
| `delete({ where })`                        | The deleted row with that unique key, or `null`  |
| `deleteMany({ where })`                    | `{ count }`                                      |

Those that return rows also accept `select`, `omit` and `include`, and the types follow.

```ts
await db.codes.deleteMany({ where: { expiresAt: { lt: new Date() } } });

// Counts an attempt, unless there were too many. Safe with concurrent requests.
const { count } = await db.codes.updateMany({ where: { id, attempts }, data: { attempts: attempts + 1 } });

// Uses a code only once: a single call gets the row
const code = await db.codes.delete({ where: { id } });
```

- **Conditions** accept a value, or `equals`, `not`, `in`, `notIn`, `lt`, `lte`, `gt` and `gte`, combined with `AND`, `OR` and `NOT`.
- **Unique keys** can be composite, e.g. `where: { provider, providerAccountId }`. Columns that aren't one throw `FIELD_NOT_UNIQUE`.

Coming from Prisma, these are the differences:

|                                               | Prisma                               | nyx-auth                                                                                    |
| --------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------- |
| `where: {}` in `findMany`, `deleteMany`...    | Matches every row                    | Throws. Leave `where` out to read every row                                                 |
| `where: { userId: undefined }`                | Ignores the condition                | Throws                                                                                      |
| `OR: []`                                      | Matches nothing                      | Throws                                                                                      |
| `updateMany` and `deleteMany` without `where` | Changes every row                    | Type error, and throws                                                                      |
| `update` and `delete` without a match         | Throws `P2025`                       | Returns `null`                                                                              |
| Unique key of several columns                 | `where: { a_b: { a, b } }`           | `where: { a, b }`                                                                           |
| `findUnique` by a column that isn't unique    | Type error                           | Throws `FIELD_NOT_UNIQUE`                                                                   |
| `select` along with `include` or `omit`       | Type error                           | Allowed, `select` only lists columns                                                        |
| Options of `include`                          | Also `take`, `skip`, `distinct`      | `where`, `orderBy`, `select`, `omit`, `include`                                             |
| Nested writes                                 | `create`, `connect`, `update`...     | `create` in `create`, for "many" relations                                                  |
| Filters on relations                          | `some`, `every`, `none`, `is`        | None                                                                                        |
| Text filters                                  | `contains`, `startsWith`, `mode`...  | None                                                                                        |
| Atomic updates                                | `{ increment: 1 }`...                | None, see the example above                                                                 |
| `createMany`                                  | Has `skipDuplicates`                 | All or none                                                                                 |
| `$transaction`                                | Covers the tables, with a time limit | `ctx.transaction` also covers `ctx.user` and `ctx.session`, and runs again after a conflict |

`upsert`, `createManyAndReturn`, `aggregate`, `groupBy`, `distinct`, `cursor`, `findUniqueOrThrow`, `findFirstOrThrow` and raw queries don't exist.

> [!WARNING]
> Conditions other than unique lookups accept operators, so make sure that a value coming from a request is a string: `{ token: { not: "" } }` would match any token.

Failed queries throw an `ADAPTER_ERROR`, whose `cause` is an `AdapterError` with the reason: `UNIQUE_VIOLATION` for a duplicate, or `INVALID_QUERY` for wrong arguments.

### Relations

Declare the relations between the plugin's tables once, and use their type:

```ts
const organizationRelations = {
	members: { type: "many", table: "members", column: "id", references: "organizationId" },
} as const;
const memberRelations = {
	organization: { type: "one", table: "organizations", column: "organizationId", references: "id" },
} as const;

type Tables<Organizations extends string, Members extends string> = {
	organizations: DatabaseTable<Organizations, Organization, Organization, typeof organizationRelations>;
	members: DatabaseTable<Members, Member, Member, typeof memberRelations>;
};

// In the plugin
tables: {
	organizations: { name: options.organizationsTable, relations: organizationRelations },
	members: { name: options.membersTable, relations: memberRelations },
},
```

Then load them, or create rows along with their parent, in a transaction:

```ts
await db.organizations.create({ data: { id, name, members: { create: { userId, role: "owner" } } } });

const organization = await db.organizations.findUnique({
	where: { id },
	include: { members: { select: { userId: true }, where: { role: "owner" } } },
});
organization?.members[0]?.userId;
```

`column` is always in the table that declares the relation. A "one" relation is read with a join, and a "many" relation with another query for all of the rows. The users table is not available, use `ctx.user.raw` instead.

### Transactions in plugins

`ctx.transaction` is `nyx.transaction` for plugins. `tx` has everything `ctx` has, so it covers users, sessions and your tables:

```ts
await ctx.transaction(async (tx) => {
	await tx.db.codes.deleteMany({ where: { userId } });
	await tx.user.updateAttributes(userId, { emailVerified: true });
	await tx.session.invalidateAll(userId);
});
```

When the app calls the plugin through `tx.auth`, it is part of the app's transaction. This is how an app creates a user and links an account at once, since plugins don't create users:

```ts
await nyx.transaction(async (tx) => {
	const user = await tx.user.create({ email });
	await tx.auth.linkedAccounts.link(user.id, "google", providerAccountId);
});
```

## Acknowledgements

nyx-auth implements the session design of Lucia's [`auth_session.ts`](https://github.com/lucia-auth/lucia/blob/main/code/auth_session.ts), behind an adapter-based API inspired by [Lucia v3](https://github.com/lucia-auth/lucia/tree/v3). Its JWT checks follow those of [jose](https://github.com/panva/jose).

## License

[MIT](https://github.com/islamzaoui/nyx-auth/blob/main/LICENSE)
