# @nyx-auth/core

> [!IMPORTANT]  
> Nyx currently is just a reimplementation of [lucia](https://github.com/lucia-auth/lucia/tree/v3) with a few personal modifications. The API is not stable and may change in the future. Use at your own risk.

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
on the first call. Values are compared as is, so normalize them (e.g.
lowercase emails) the same way you do before storing them.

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

## Custom adapters

Implement the `Adapter` interface to support any database or storage backend.

```ts
import { type Adapter, AdapterError, type Attributes, type DatabaseSession, type DatabaseUser } from "@nyx-auth/core";
```

### `Adapter`

| Method                                  | Returns                       |
| --------------------------------------- | ----------------------------- |
| `insertSession(session)`                | `DatabaseSession`             |
| `updateSessionbyId(sessionId, session)` | `void`                        |
| `deleteSessionById(sessionId)`          | `boolean` (deleted?)          |
| `deleteSessionsByUserId(userId)`        | `boolean` (deleted?)          |
| `deleteExpiredSessions(olderThan)`      | `number` (deleted count)      |
| `insertUser(user)`                      | `DatabaseUser`                |
| `findUserById(userId)`                  | `DatabaseUser` or `null`      |
| `findUserByUnique(field, value)`        | `DatabaseUser` or `null`      |
| `updateUserbyId(userId, user)`          | `void`                        |
| `deleteUserById(userId)`                | `void`                        |
| `findSessionWithUserById(sessionId)`    | `{ session, user }` or `null` |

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

`findUserByUnique` receives `id` or the name of an attribute, and must throw `FIELD_NOT_UNIQUE` when that field doesn't uniquely identify a user.

## API

### `new Nyx(options)`

| Option                          | Type                   | Default               |
| ------------------------------- | ---------------------- | --------------------- |
| `adapter`                       | `Adapter`              | (required)            |
| `session.inactivityTimeout`     | `TimeSpan`             | `10 days`             |
| `session.activityCheckInterval` | `TimeSpan`             | `1 hour`              |
| `session.now`                   | `() => Date`           | `() => new Date()`    |
| `session.mapSessionAttributes`  | `(db) => SessionAttrs` | (required)            |
| `user.createId`                 | `() => string`         | `crypto.randomUUID()` |
| `user.mapUserAttributes`        | `(db) => UserAttrs`    | (required)            |

`session.now` returns the current time used for expiry checks, creation
timestamps and `lastVerifiedAt` refresh. Override it in tests to control time
deterministically instead of sleeping against the real clock.

### `nyx.session`

| Method                                    | Returns                        |
| ----------------------------------------- | ------------------------------ |
| `create(userId, attributes)`              | `{ token, value: NyxSession }` |
| `validateToken(token)`                    | `NyxSession` or `null`         |
| `invalidate(id)`                          | `boolean` (deleted?)           |
| `invalidateAll(userId)`                   | `boolean` (deleted?)           |
| `updateAttributes(sessionId, attributes)` | `void`                         |

`create` fetches the user before storing the session, and throws a `NyxError` with
the code `USER_NOT_FOUND` if it does not exist.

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
  cookie** and never in `localStorage`, URLs, or logs. Read the token from the
  cookie on each request, validate it, and set a new cookie when the session
  is refreshed.
- **Invalidate sessions on credential changes.** Call `invalidateAll(userId)`
  when a user changes their password, email, or when you suspect compromise.
  Also call it on privilege escalation if you want to force re-authentication.
- **Mappers are required.** The attribute mappers define exactly what your
  app sees — only map the fields your app needs, and keep `passwordHash`,
  TOTP secrets, provider tokens, etc. out of the mapped shape. Read those
  through `nyx.user.raw`, and never send its results to a client.
- **Delete the user's sessions when deleting a user.** `validateToken` fails
  closed for orphaned sessions (the join finds no user), but add
  `ON DELETE CASCADE` to the sessions table so rows don't accumulate.
- **Don't serialize `NyxError.cause` to clients.** It can contain
  database internals (driver errors, query details).
- **Validate session tokens server-side on every request** — the token is the
  only credential; there is no client-side state to trust.
- `session.inactivityTimeout` and `session.activityCheckInterval` must both be
  greater than zero, and the check interval must be smaller than the timeout.
  Invalid configurations throw at construction time.
