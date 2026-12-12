# @nyx-auth/core

> [!IMPORTANT]  
> Nyx currently is just a reimplementation of [lucia](https://github.com/lucia-auth/lucia/tree/v3) with a few personal modifications. The API is not stable and may change in the future. Use at your own risk.

The core library for nyx-auth. Provides session management and user management via a namespaced API.

## Installation

```bash
bun add @nyx-auth/core
```

The package is **ESM-only**: use `import`, not `require()` (a CommonJS `require` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`). It needs Node.js 20 or newer, or any runtime with global `crypto` (Bun, Deno, Cloudflare Workers).

### Differences from lucia v3

- Mutations are scoped to a user: `invalidate(userId, sessionId)` and `updateAttributes(userId, sessionId, ...)` only touch that user's own sessions.
- A raw API (`nyx.session.raw`, `nyx.user.raw`) gives unmapped, server-side access to stored records, separate from the mapped public shapes.
- The attribute mappers are optional and expose nothing by default, so nothing leaks to your app by accident.
- Users are managed too (`nyx.user.*`), with lookup by any unique attribute (`getBy`).
- Methods throw typed errors (`NyxError`, `AdapterError`) instead of returning error values.

## Usage

### Create instance & Infer types

```ts
import { Nyx } from "@nyx-auth/core";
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
type Session = typeof nyx.session.$infer;
type User = typeof nyx.user.$infer;
```

`nyx.user.getBy` only accepts the attributes the adapter reports as unique, and
types the value from the column. The Drizzle adapter finds them in your table
definition (see its README); pass `uniqueKeys` there to also narrow the accepted
keys at compile time.

### Session management

```ts
const { token, value: session } = await nyx.session.create(userId, { ipAddress: "..." });

const validated = await nyx.session.validateToken(token); // null if the token is missing, invalid or expired
if (validated) {
    const { session, user, fresh } = validated;
    if (fresh) {
        // lastVerifiedAt was just refreshed: re-send the cookie to extend its expiry
    }
}

await nyx.session.invalidate(userId, sessionId); // false if the user has no such session
await nyx.session.invalidateAll(userId); // false if the user had no sessions
await nyx.session.invalidateAll(userId, { except: session.id }); // "sign out all other devices"
const rotated = await nyx.session.rotate(userId, sessionId); // new token, same session; null if no active session matched
await nyx.session.updateAttributes(userId, sessionId, { ipAddress: "..." }); // false if the user has no such session
```

### User management

```ts
const user = await nyx.user.create({ email, passwordHash });

const existingUser = await nyx.user.get(userId); // null if the user does not exist
const byUsername = await nyx.user.getBy("username", username); // any unique attribute
await nyx.user.updateAttributes(userId, { email: "new@example.com" }); // false if the user does not exist
await nyx.user.delete(userId); // false if the user does not exist
```

> [!IMPORTANT]
> `mapUserAttributes` and `mapSessionAttributes` are **optional**. They map
> the raw user/session table columns (except reserved ones) to what your app
> receives from `validateToken()` and `user.get()`. Without them nothing is
> exposed (sessions and users only have their base fields), so a column such as
> `passwordHash`, a TOTP secret or an OAuth provider token can never leak to a
> client by accident. Only map the fields your app needs.

### Session lifetime

Sessions are sliding: a session expires after `session.inactivityTimeout`
(10 days by default) without activity, and every time `validateToken` refreshes
it (at most once per `session.activityCheckInterval`, 1 hour by default) the
expiry moves back by the full timeout. A session that keeps being used never
expires.

Give the cookie the same duration, and re-send it when `validateToken` reports
`fresh: true`:

```ts
const SESSION_TIMEOUT = new TimeSpan(10, "d");

const nyx = new Nyx({ adapter, session: { inactivityTimeout: SESSION_TIMEOUT } });

setCookie(c, "session", token, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: SESSION_TIMEOUT.seconds() });
```

Expired rows are cleaned up with `nyx.session.invalidateExpiredSessions()`. On a
large table pass a limit and loop, so one `DELETE` does not lock the table:

```ts
while ((await nyx.session.invalidateExpiredSessions({ limit: 1000 })) === 1000) {}
```

### User ids

`user.createId` defaults to `crypto.randomUUID()` (a random UUIDv4). For large
user tables, time-ordered ids such as UUIDv7 keep new rows together in the
primary key index and are worth using:

```ts
const nyx = new Nyx({ adapter, user: { createId: () => Bun.randomUUIDv7() } });
```

## TimeSpan

A helper for specifying time durations in configuration options.

```ts
import { TimeSpan } from "@nyx-auth/core";

const span = new TimeSpan(30, "m");             // 30 minutes
const span = new TimeSpan(7, "d");              // 7 days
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
| `elapsedSince(from: Date, now: Date)` | `boolean` |

## Error handling

Methods throw on failure, like any other async JavaScript code.

- **Database errors** are thrown unchanged. If the database fails, the error your adapter threw reaches your code as-is.
- **Library errors** are thrown as a `NyxError`, with a `code` you can narrow on.
- **Adapter errors** are thrown as an `AdapterError` for failures the adapter detects itself. Adapters never throw a `NyxError`.

```ts
import { NyxError } from "@nyx-auth/core";

try {
    new Nyx({ ... });
} catch (error) {
    if (NyxError.is(error) && error.code === "INVALID_OPTIONS") {
        // fix the configuration
    }
    throw error;
}
```

Prefer `NyxError.is(error)` and `AdapterError.is(error)` over `instanceof`. They
check a brand (`Symbol.for("nyx-auth.NyxError")`), so they still work when two
copies of `@nyx-auth/core` are installed (monorepos, an adapter that bundles its
own copy), where `instanceof` fails.

`NyxError` codes (thrown by nyx-auth itself):

| `code`              | Thrown when                                                              |
| ------------------- | ------------------------------------------------------------------------ |
| `INVALID_OPTIONS`   | `Nyx` is constructed with an invalid session timeout or check interval, or `invalidateExpiredSessions` gets an invalid `limit` |
| `INVALID_TIME_SPAN` | `TimeSpan` is created with a value that is not finite, overflows, or has an unknown unit |
| `UNIQUE_VIOLATION`  | `user.create` or `user.updateAttributes` hits a unique attribute that is already taken (e.g. a username). `error.fields` / `error.constraint` say which one, when the database reports it |
| `ID_COLLISION`      | `user.create` generated an id that is already in use. Retry, it is not a taken attribute |
| `USER_NOT_FOUND`    | `session.create` is called for a user that does not exist (needs the sessions → users foreign key, which also makes the database reject orphan sessions) |

```ts
try {
    await nyx.user.create({ username, email, passwordHash });
} catch (error) {
    if (NyxError.is(error) && error.code === "UNIQUE_VIOLATION") {
        // error.fields is e.g. ["email"] (PostgreSQL, SQLite) and error.constraint the key name (PostgreSQL, MySQL)
    }
}
```

`AdapterError` codes (thrown by an adapter):

| `code`                | Thrown when                                                              |
| --------------------- | ------------------------------------------------------------------------ |
| `INVALID_OPTIONS`     | the adapter is constructed with invalid options                          |
| `INVALID_UNIQUE_KEY`  | `getBy` is called with an attribute that is not a unique column          |
| `ID_COLLISION`        | `insertUser` hits the primary key of the users table (the id is in use)  |
| `FOREIGN_KEY_VIOLATION` | `insertSession` references a user that does not exist                  |
| `INSERT_NOT_RETURNED` | the adapter inserted a row but could not read it back                    |
| `UNIQUE_VIOLATION`    | `insertUser` or `updateUserById` hits a unique constraint of the users table, with `fields` / `constraint` when the database reports them |

## Custom adapters

Implement the `Adapter` interface to support any database or storage backend.

```ts
import {
    type Adapter,
    type Attributes,
    type DatabaseSession,
    type DatabaseUser,
} from "@nyx-auth/core";
```

### `Adapter`

Methods return the value described below, or `null`/`false`/`0` where the table says so. On failure they **throw**, and the error reaches the caller unchanged.

| Method                                           | Returns                       |
| ------------------------------------------------ | ----------------------------- |
| `insertSession(session)`                         | `DatabaseSession`             |
| `updateSessionById(userId, sessionId, session)`  | `boolean` (updated?)          |
| `deleteSessionById(userId, sessionId)`           | `boolean` (deleted?)          |
| `deleteSessionsByUserId(userId, { exceptSessionId? })` | `boolean` (deleted?)    |
| `deleteExpiredSessions({ inactiveBefore, limit? })` | `number` (deleted count) |
| `findSessionsByUserId(userId)`                   | `DatabaseSession[]`           |
| `insertUser(user)`                               | `DatabaseUser`                |
| `findUserById(userId)`                           | `DatabaseUser` or `null`      |
| `findUserByUniqueAttribute(key, value)`          | `DatabaseUser` or `null`      |
| `updateUserById(userId, user)`                   | `boolean` (updated?)          |
| `deleteUserById(userId)`                         | `boolean` (deleted?)          |
| `findSessionById(sessionId)` (optional)          | `DatabaseSession` or `null`   |
| `findSessionWithUserById(sessionId)`             | `{ session, user }` or `null` |

`findSessionById` is optional. `nyx.session.raw.get` and `nyx.session.rotate` use
it when present and otherwise fall back to `findSessionWithUserById`, which also
needs the user row. `deleteExpiredSessions` deletes sessions last verified at or
before `inactiveBefore`, at most `limit` of them.

`updateSessionById` and `deleteSessionById` must only touch a session that
belongs to `userId`. `findUserByUniqueAttribute` must throw an `AdapterError` with
code `INVALID_UNIQUE_KEY` for a key that is not a unique, non-primary column.

`insertUser` and `updateUserById` must throw an `AdapterError` with code
`UNIQUE_VIOLATION` (keeping the database error as its `cause`, and setting
`fields` / `constraint` when the database reports them) when a unique
constraint is violated, or `ID_COLLISION` when the primary key collided.
Core turns them into `NyxError("UNIQUE_VIOLATION")` and `NyxError("ID_COLLISION")`
for `nyx.user.create` and `nyx.user.updateAttributes`; any other error propagates
unchanged.

`insertSession` should throw an `AdapterError` with code `FOREIGN_KEY_VIOLATION`
when the user does not exist. Core turns it into `NyxError("USER_NOT_FOUND")`.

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

// Defines the select and insert attribute shapes separately
type Attributes<Select, Insert> = {
    select: Select;
    insert: Insert;
};
```

Throw an error from an adapter method when an operation fails. Do not return errors. Database errors are passed through to the application as-is, so do not put secrets in their message. For a failure the adapter detects itself that is not a database failure, throw an `AdapterError` with one of its codes from [Error handling](#error-handling) — adapters must never throw a `NyxError`.

## API

### `new Nyx(options)`

| Option                          | Type                   | Default               |
| ------------------------------- | ---------------------- | --------------------- |
| `adapter`                       | `Adapter`              | (required)            |
| `session.inactivityTimeout`     | `TimeSpan`             | `10 days`             |
| `session.activityCheckInterval` | `TimeSpan`             | `1 hour`              |
| `session.mapSessionAttributes`  | `(db) => SessionAttrs` | `() => ({})`          |
| `user.createId`                 | `() => string`         | `crypto.randomUUID()` |
| `user.mapUserAttributes`        | `(db) => UserAttrs`    | `() => ({})`          |

`session` and `user` themselves are optional too: `new Nyx({ adapter })` works.

`nyx.user.getBy` looks a user up by a unique attribute such as `username`
or `email`. The adapter reads which attributes are unique from the database
schema, so nothing needs to be listed in the options. Passing a non-unique
attribute, or the primary key, throws an `AdapterError` with code `INVALID_UNIQUE_KEY`.

### `nyx.session`

| Method                                            | Returns                       |
| ------------------------------------------------- | ----------------------------- |
| `create(userId, attributes?)`                     | `{ token, value }`            |
| `validateToken(token)`                            | `{ session, user, fresh }` or `null` |
| `rotate(userId, sessionId)`                       | `{ token, value }` or `null`  |
| `listByUserId(userId)`                            | `Session[]`                   |
| `invalidate(userId, sessionId)`                   | `boolean` (deleted?)          |
| `invalidateAll(userId, { except? })`              | `boolean` (deleted?)          |
| `invalidateExpiredSessions({ limit? })`           | `number` (deleted count)      |
| `updateAttributes(userId, sessionId, attributes)` | `boolean` (updated?)          |
| `$infer`                                          | `Session<SessionAttrs>`       |

`attributes` of `create` is optional when none of the session table's attributes
is required. `validateToken` also accepts `null` and `undefined` (always `null`
back), so `validateToken(getCookie(c, "session"))` needs no guard. `rotate` issues
a new secret for an existing session and invalidates the old token: call it after
a privilege change (sign in, 2FA, password change) to defend against session
fixation.

`nyx.session.raw` returns stored session records without `mapSessionAttributes`,
including the secret hash. Server-side only.

| Raw method             | Returns                     |
| ---------------------- | --------------------------- |
| `get(id)`              | `DatabaseSession` or `null` |
| `listByUserId(userId)` | `DatabaseSession[]`         |

### `nyx.user`

| Method                             | Returns           |
| ---------------------------------- | ----------------- |
| `create(attributes)`               | `User`            |
| `get(id)`                          | `User` or `null`  |
| `getBy(key, value)`                | `User` or `null`  |
| `updateAttributes(id, attributes)` | `boolean` (updated?) |
| `delete(id)`                       | `boolean` (deleted?) |
| `$infer`                           | `User<UserAttrs>` |

`nyx.user.raw` returns stored user records without `mapUserAttributes`,
including password hashes. Server-side only, for example to check credentials.

| Raw method          | Returns                  |
| ------------------- | ------------------------ |
| `get(id)`           | `DatabaseUser` or `null` |
| `getBy(key, value)` | `DatabaseUser` or `null` |

All methods above throw the adapter's error when the database fails. See [Error handling](#error-handling).

## Security guidance

- **Only `validateToken` authorizes.** Session IDs are not secrets — never
  gate access with anything else.
- **Store the token in an `HttpOnly`, `Secure`, `SameSite=Lax` (or `Strict`)
  cookie** and never in `localStorage`, URLs, or logs. Read the token from the
  cookie on each request, validate it, and re-send the cookie (with the same
  `Max-Age` as the inactivity timeout) when `validateToken` reports
  `fresh: true`, so it does not expire in the browser while the session is still
  active.
- **Invalidate sessions on credential changes.** Call
  `invalidateAll(userId, { except: currentSessionId })` when a user changes their
  password or email (signs out their other devices), or `invalidateAll(userId)`
  when you suspect compromise.
- **Rotate on privilege changes.** Call `rotate(userId, sessionId)` after sign
  in, 2FA completion or a role change, so a token planted before it is useless.
- **Mappers decide what your app sees.** Without them nothing is exposed. When
  you add them, only map the fields your app needs, and keep `passwordHash`,
  TOTP secrets, provider tokens, etc. out of the mapped shape.
- **Delete the user's sessions when deleting a user.** `validateToken` fails
  closed for orphaned sessions (the join finds no user), but add
  `ON DELETE CASCADE` to the sessions table so rows don't accumulate.
- **Don't serialize adapter errors to clients.** They can contain
  database internals (driver errors, query details).
- **Validate session tokens server-side on every request** — the token is the
  only credential; there is no client-side state to trust.
- `session.inactivityTimeout` and `session.activityCheckInterval` must both be
  greater than zero, and the check interval must be smaller than the timeout.
  Invalid configurations throw at construction time.
