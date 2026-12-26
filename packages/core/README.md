# @nyx-auth/core

> [!IMPORTANT]  
> Nyx implements the session design of Lucia's [`auth_session.ts`](https://github.com/lucia-auth/lucia/blob/main/code/auth_session.ts) behind an adapter-based API inspired by [Lucia v3](https://github.com/lucia-auth/lucia/tree/v3), with a few personal modifications. The API is not stable and may change in the future. Use at your own risk.

The core library for nyx-auth. Provides session management and user management via a namespaced API.

## Installation

```bash
bun add @nyx-auth/core
```

## Usage

### Create instance & Infer types

```ts
import { type InferSession, type InferUser, Nyx } from "@nyx-auth/core";
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter"; // or any other adapter

const nyx = new Nyx({
	adapter: DrizzleAdapter.sqlite({ db, tables: { sessions, users } }),
	session: {
		mapSessionAttributes: (attributes) => ({ ipAddress: attributes.ipAddress }),
	},
	user: {
		mapUserAttributes: (attributes) => ({
			email: attributes.email,
		}),
	},
});

// Type inference
type Session = InferSession<typeof nyx>;
type User = InferUser<typeof nyx>; // same as Session["user"]
```

A session is a single object: the fields managed by nyx-auth, your mapped session attributes, and the user it belongs to.

```ts
type Session = {
	id: string;
	createdAt: Date;
	lastVerifiedAt: Date;
	ipAddress: string; // from mapSessionAttributes
	user: {
		id: string;
		email: string; // from mapUserAttributes
	};
};
```

### Session management

```ts
const sessionResult = await nyx.session.create(userId, { ipAddress: "..." });
const { token, value: session } = sessionResult;

const validated = await nyx.session.validateToken(token);
if (validated) {
	validated.id;
	validated.user.id;
}

const deleted = await nyx.session.invalidate(sessionId); // false if no session matched
const allDeleted = await nyx.session.invalidateAll(userId); // false if the user had no sessions
await nyx.session.updateAttributes(sessionId, { ipAddress: "..." });
```

### User management

```ts
const user = await nyx.user.create({ email, passwordHash });

const existingUser = await nyx.user.get(userId);
const userByEmail = await nyx.user.findUnique("email", email);
await nyx.user.updateAttributes(userId, { email: "new@example.com" });
await nyx.user.delete(userId);
```

> [!IMPORTANT]
> `mapUserAttributes` and `mapSessionAttributes` are **required**. They map
> the raw user/session table columns (except reserved ones) to what your app
> receives from `validateToken()` and `user.get()`. Without them, every column
> — including `passwordHash`, TOTP secrets, or OAuth provider tokens — would
> be returned to your application and could leak to any client you serialize
> the user object to. Only map the fields your app needs.
>
> The keys set by nyx-auth can't be returned from the mappers: `id` for users,
> and `id`, `createdAt`, `lastVerifiedAt` and `user` for sessions. Doing so is
> a type error.

#### Reading sensitive attributes

`nyx.user.raw` returns users with every stored attribute, skipping
`mapUserAttributes`. Use it on the server when you need a sensitive one, such
as the password hash when signing in:

```ts
const user = await nyx.user.raw.findUnique("email", email);
if (!user || !(await verifyPassword(user.passwordHash, password))) {
	// invalid credentials
}
```

Never send a raw user to a client.

#### Unique fields

`findUnique` autocompletes every user field and infers the type of its value.
Types can't tell which columns are unique, so the adapter checks that at
runtime: any other field throws a `NyxError` with the code `FIELD_NOT_UNIQUE`
on the first call. Values are passed to the database as is and compared by its
rules, which are case-sensitive in SQLite and PostgreSQL but not in MySQL by
default. Validate them the same way as before storing them, e.g. by only
accepting lowercase emails.

## Session expiration

By default, a session expires after 10 days without activity, and using it extends it. Change the duration with `inactivityTimeout`:

```ts
session: {
	inactivityTimeout: new TimeSpan(30, "d"),
	// ...
}
```

To make sessions expire at a fixed time after signing in, no matter how much they are used, set `absoluteTimeout` instead:

```ts
session: {
	absoluteTimeout: new TimeSpan(12, "h"),
	// ...
}
```

Set both to expire sessions at whichever comes first, e.g. after 30 days without activity, and after 90 days in any case:

```ts
session: {
	inactivityTimeout: new TimeSpan(30, "d"),
	absoluteTimeout: new TimeSpan(90, "d"),
	// ...
}
```

The 10 day inactivity timeout only applies when neither is set. Expiration is computed from the current options, so changing them also applies to existing sessions.

## TimeSpan

A helper for specifying time durations in configuration options.

```ts
import { TimeSpan } from "@nyx-auth/core";

const span = new TimeSpan(30, "m"); // 30 minutes
const span = new TimeSpan(7, "d"); // 7 days
```

| Unit | TimeSpanUnit |
| ---- | ------------ |
| `ms` | milliseconds |
| `s`  | seconds      |
| `m`  | minutes      |
| `h`  | hours        |
| `d`  | days         |
| `w`  | weeks        |

**Methods:**

| Method                                | Returns   |
| ------------------------------------- | --------- |
| `milliseconds()`                      | `number`  |
| `seconds()`                           | `number`  |
| `toDate()`                            | `Date`    |
| `elapsedSince(from: Date, now: Date)` | `boolean` |

## Error handling

Every method throws a `NyxError` on failure, with a typed `code` telling you what went wrong. Expected outcomes, such as an invalid token or an unknown user, are returned as `null` or `false` instead.

```ts
import { NyxError } from "@nyx-auth/core";

try {
	await nyx.user.create({ email, passwordHash });
} catch (error) {
	if (NyxError.is("USER_ALREADY_EXISTS", error)) {
		// The email is already taken
		return;
	}
	throw error;
}
```

| Code                  | Meaning                                                                        |
| --------------------- | ------------------------------------------------------------------------------ |
| `USER_ALREADY_EXISTS` | Another user already has one of the unique attributes, e.g. the email is taken |
| `USER_NOT_FOUND`      | The user to create a session for does not exist                                |
| `USER_IN_USE`         | The user cannot be deleted because other records still depend on it            |
| `FIELD_NOT_UNIQUE`    | `findUnique` was called with a field that is not unique, named in the `cause`  |
| `ADAPTER_ERROR`       | The adapter failed for any other reason, e.g. the database is unreachable      |
| `UNEXPECTED_ERROR`    | Something other than the adapter failed, e.g. an attribute mapper threw        |

The original error is available via `error.cause`.

## Logging

Nothing is logged by default. Pass your `logger` to see what isn't thrown. `console`, Pino, Winston and any other logger with `debug` and `warn` methods work as is:

```ts
const nyx = new Nyx({
	logger: console, // or pino(), winston.createLogger(), ...
	// ...
});
```

| Level   | Logged when                                                                                                             |
| ------- | ----------------------------------------------------------------------------------------------------------------------- |
| `warn`  | `validateToken` failed to refresh `lastVerifiedAt` or to delete an expired session, with the reason                     |
| `debug` | `validateToken` rejected a token because it is malformed, its session is not found or expired, or its secret is wrong    |

Each method is called with a single string.

Session tokens and secrets are never logged. Errors thrown as a `NyxError` aren't logged either, so your app can handle them once. A logger that throws never affects the result.

## Custom adapters

Implement the `Adapter` interface to support any database or storage backend.

```ts
import { type Adapter, AdapterError, type Attributes, type DatabaseSession, type DatabaseUser } from "@nyx-auth/core";
```

### `Adapter`

| Method                                    | Returns                       |
| ----------------------------------------- | ----------------------------- |
| `insertSession(session)`                  | `DatabaseSession`             |
| `updateSessionbyId(sessionId, session)`   | `void`                        |
| `deleteSessionById(sessionId)`            | `boolean` (deleted?)          |
| `deleteSessionsByUserId(userId)`          | `boolean` (deleted?)          |
| `deleteExpiredSessions(cutoffs)`          | `number` (deleted count)      |
| `insertUser(user)`                        | `DatabaseUser`                |
| `findUserById(userId)`                    | `DatabaseUser` or `null`      |
| `findUserByUnique(field, value)`          | `DatabaseUser` or `null`      |
| `updateUserbyId(userId, user)`            | `void`                        |
| `deleteUserById(userId)`                  | `void`                        |
| `findSessionWithUserById(sessionId)`      | `{ session, user }` or `null` |

### Type reference

```ts
// Shape of a raw session row from the database
interface DatabaseSession<A = object> {
	id: string;
	userId: string;
	secretHash: Uint8Array;
	createdAt: Date;
	lastVerifiedAt: Date;
	attributes: A;
}

// Shape of a raw user row from the database
interface DatabaseUser<A = object> {
	id: string;
	attributes: A;
}

// The changes to write to a session or user row. Omitted fields are left untouched
interface DatabaseSessionUpdate<A = object> {
	lastVerifiedAt?: Date;
	attributes?: Partial<A>;
}
interface DatabaseUserUpdate<A = object> {
	attributes?: Partial<A>;
}

// The attribute shapes read from and written to the database.
// Insert only needs to be set when it differs, e.g. for columns with defaults
type Attributes<Select, Insert = Select> = {
	select: Select;
	insert: Insert;
};
```

Type your adapter with the attributes it stores, and `Nyx` infers the rest from it:

```ts
class MyAdapter implements Adapter<Attributes<{ ipAddress: string }>, Attributes<{ email: string }>> {
	// ...
}
```

Adapter methods must throw on failure, never return the error. Throw an `AdapterError` with the `operation` name, the underlying `cause` and a `code` (`UNIQUE_VIOLATION`, `FOREIGN_KEY_VIOLATION`, `FIELD_NOT_UNIQUE` or the default `DATABASE_ERROR`), which nyx-auth translates into the `NyxError` thrown to the application.

`deleteExpiredSessions` receives `{ lastVerifiedAt?: Date, createdAt?: Date }`, with a cutoff for each configured timeout. Delete the sessions where either date is at or before its cutoff, and ignore cutoffs that are not set.

`findUserByUnique` receives `id` or the name of an attribute, and must throw `FIELD_NOT_UNIQUE` when that field doesn't uniquely identify a user.

## API

### `new Nyx(options)`

| Option                          | Type                   | Default               |
| ------------------------------- | ---------------------- | --------------------- |
| `adapter`                       | `Adapter`              | (required)            |
| `logger`                        | `Logger`               | (none)                |
| `session.inactivityTimeout`     | `TimeSpan`             | `10 days`             |
| `session.absoluteTimeout`       | `TimeSpan`             | (none)                |
| `session.activityCheckInterval` | `TimeSpan`             | `1 hour`              |
| `session.mapSessionAttributes`  | `(db) => SessionAttrs` | (required)            |
| `user.createId`                 | `() => string`         | `crypto.randomUUID()` |
| `user.mapUserAttributes`        | `(db) => UserAttrs`    | (required)            |

### `nyx.session`

| Method                                    | Returns                        |
| ----------------------------------------- | ------------------------------ |
| `create(userId, attributes)`              | `{ token, value: NyxSession }` |
| `validateToken(token)`                    | `NyxSession` or `null`         |
| `invalidate(id)`                          | `boolean` (deleted?)           |
| `invalidateAll(userId)`                   | `boolean` (deleted?)           |
| `invalidateExpiredSessions()`             | `number` (deleted count)       |
| `updateAttributes(sessionId, attributes)` | `void`                         |

`create` fetches the user before storing the session, and throws a `NyxError` with
the code `USER_NOT_FOUND` if it does not exist.

Expired sessions are only deleted when their token is used again, so call
`invalidateExpiredSessions` regularly (e.g. from a cron job) to remove the rest.

### `nyx.user`

| Method                             | Returns                          |
| ---------------------------------- | -------------------------------- |
| `create(attributes)`               | `NyxUser`                        |
| `get(id)`                          | `NyxUser` or `null`              |
| `findUnique(field, value)`         | `NyxUser` or `null`              |
| `raw.get(id)`                      | user with every column or `null` |
| `raw.findUnique(field, value)`     | user with every column or `null` |
| `updateAttributes(id, attributes)` | `void`                           |
| `delete(id)`                       | `void`                           |

### Types

| Type                                  | Description                                                         |
| ------------------------------------- | ------------------------------------------------------------------- |
| `InferSession<typeof nyx>`            | The `NyxSession` of an instance                                     |
| `InferUser<typeof nyx>`               | The `NyxUser` of an instance                                        |
| `InferRawUser<typeof nyx>`            | The user returned by `nyx.user.raw`, with every stored attribute    |
| `NyxSession<SessionAttrs, UserAttrs>` | `{ id, createdAt, lastVerifiedAt, ...SessionAttrs, user: NyxUser }` |
| `NyxUser<UserAttrs>`                  | `{ id, ...UserAttrs }`                                              |

## Security guidance

- **Only `validateToken` authorizes.** Session IDs are not secrets — never
  gate access with anything else.
- **Store the token in an `HttpOnly`, `Secure`, `SameSite=Lax` (or `Strict`)
  cookie**, with a `Max-Age` equal to `session.inactivityTimeout`. After each
  successful validation, set the cookie again to extend its expiration along
  with the session's. With only `session.absoluteTimeout`, use that as the
  `Max-Age` and only set the cookie when creating the session. `HttpOnly` keeps scripts from reading the token, which
  `localStorage` can't, but neither replaces protecting against XSS. Never put
  the token in URLs or logs.
- **Implement CSRF protection if the token is in a cookie.** nyx-auth doesn't
  see your requests, so it can't do this for you, and `SameSite` alone doesn't
  cover requests from your subdomains. Never change state on `GET`, and reject
  other requests whose `Sec-Fetch-Site` header is missing or not `same-origin`.
  See the [CSRF page](https://auth.pilcrowonpaper.com/csrf) of the auth book.
- **Offer to sign out everywhere.** Call `invalidateAll(userId)` when you
  suspect compromise, and consider asking users whether to do so after they
  change their password. If you always do it, tell them.
- **Verify the user's identity before they invalidate a specific session.**
  Otherwise, someone with a stolen token can keep signing out the owner.
- **Mappers are required.** The attribute mappers define exactly what your
  app sees — only map the fields your app needs, and keep `passwordHash`,
  TOTP secrets, provider tokens, etc. out of the mapped shape. Read those
  through `nyx.user.raw`, and never send its results to a client.
- **Delete users with `nyx.user.delete`,** which deletes their sessions first.
  For users deleted any other way, add `ON DELETE CASCADE` to the sessions
  table. `validateToken` rejects orphaned sessions (the join finds no user), but
  their rows would stay until `invalidateExpiredSessions` removes them.
- **Don't serialize `NyxError.cause` to clients.** It can contain
  database internals (driver errors, query details).
- **Validate session tokens server-side on every request** — the token is the
  only credential; there is no client-side state to trust.
- `session.inactivityTimeout`, `session.absoluteTimeout` and
  `session.activityCheckInterval` must be greater than zero, and the check
  interval must be smaller than the inactivity timeout, which must be smaller than
  the absolute timeout.
  Invalid configurations throw at construction time.
