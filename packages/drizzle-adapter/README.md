# @nyx-auth/drizzle-adapter

Drizzle ORM adapter for [@nyx-auth/core](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core).

## Installation

```bash
bun add @nyx-auth/drizzle-adapter @nyx-auth/core drizzle-orm@1.0.0-rc.4
```

> [!IMPORTANT]
> The adapter targets the drizzle-orm **v1** API (peer range `>=1.0.0-rc.4 <2`),
> which is currently in release candidate. RC releases can change type
> signatures between patches, so pin the exact version you install. Do not use
> the v0.x line.

The package is ESM-only and needs Node.js 20 or newer (or Bun, Deno, Cloudflare Workers).

## Usage

### SQLite

```ts
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";
import { Nyx } from "@nyx-auth/core";

const nyx = new Nyx({
    adapter: DrizzleAdapter.sqlite({ db, tables: { sessions, users } }),
    session: {
        mapSessionAttributes: (attributes) => ({
            ipAddress: attributes.ipAddress,
        }),
    },
    user: {
        mapUserAttributes: (attributes) => ({
            email: attributes.email,
        }),
    },
});
```

### PostgreSQL

```ts
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";
import { Nyx } from "@nyx-auth/core";

const nyx = new Nyx({
    adapter: DrizzleAdapter.postgres({ db, tables: { sessions, users } }),
    session: {
        mapSessionAttributes: (attributes) => ({
            ipAddress: attributes.ipAddress,
        }),
    },
    user: {
        mapUserAttributes: (attributes) => ({
            email: attributes.email,
        }),
    },
});
```

### MySQL

```ts
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";
import { Nyx } from "@nyx-auth/core";

const nyx = new Nyx({
    adapter: DrizzleAdapter.mysql({ db, tables: { sessions, users } }),
    session: {
        mapSessionAttributes: (attributes) => ({
            ipAddress: attributes.ipAddress,
        }),
    },
    user: {
        mapUserAttributes: (attributes) => ({
            email: attributes.email,
        }),
    },
});
```

### Unique keys

`nyx.user.getBy` (and `nyx.user.raw.getBy`) look a user up by a unique attribute.
The adapter finds those in your table definition when it is created: columns with
`.unique()`, and single-column unique indexes and unique constraints. Any other
key throws an `AdapterError` with code `INVALID_UNIQUE_KEY` instead of matching
several rows.

Drizzle's column types do not record uniqueness, so by default the compiler
cannot tell which attributes are unique and `getBy` type-checks any attribute.
To get that checked at compile time too, pass `uniqueKeys`:

```ts
const adapter = DrizzleAdapter.sqlite({ db, tables: { sessions, users }, uniqueKeys: ["email", "username"] });
const nyx = new Nyx({ adapter });

nyx.user.getBy("email", email); // ok, the value is typed from the column
nyx.user.getBy("nickname", name); // compile error: not a declared unique key
```

Only the listed keys are then accepted, by the types and at runtime. Each one is
checked against the table definition when the adapter is created, so a key that
is not a unique, non-primary column throws an `AdapterError` with code
`INVALID_OPTIONS`; the list cannot drift from the database.

### Factories

`DrizzleAdapter.sqlite`, `.postgres` and `.mysql` return a plain `Adapter` from
`@nyx-auth/core`. There is no adapter class to construct.

The session and user tables must have **distinct names** — the adapter joins them
in a single query and looks up the result by table name, so same-named tables
(e.g. in different schemas) are rejected at construction.

### Driver support

- **MySQL**: inserting sessions/users is done inside a transaction (to read the
  row back, since MySQL has no `RETURNING`). This requires a
  transaction-capable driver such as `mysql2` or PlanetScale; proxy-style
  drivers without transaction support cannot insert.
- **Update and delete result reporting** (`invalidate` / `invalidateAll` /
  `updateAttributes` return values) works with both mysql2-style tuple results
  and PlanetScale-style object results. Drivers that only count changed rows
  report `false` from `updateAttributes` when every value was already stored.

## Errors

When a database operation fails, the adapter throws. Failures the adapter does not classify propagate unchanged. Classified failures are thrown as an `AdapterError`, with the database error as its `cause`. For user writes, core converts `UNIQUE_VIOLATION` and `ID_COLLISION` into a `NyxError` with the same code, so catch `NyxError` around `nyx.user.create` and `nyx.user.updateAttributes`. Other adapter failures reach your code as `AdapterError`. Inserting a session for a user that does not exist throws an `AdapterError` with code `FOREIGN_KEY_VIOLATION`, which core converts into a `NyxError` with code `USER_NOT_FOUND` from `nyx.session.create`.

`findUserByUniqueAttribute(key, value)` (behind `nyx.user.getBy`) throws an `AdapterError` with code `INVALID_UNIQUE_KEY` for a key that is not a unique, non-primary column of the users table. This includes the primary key and columns that are only part of a composite unique key. If an inserted row cannot be read back, the adapter throws an `AdapterError` with code `INSERT_NOT_RETURNED`. Constructing the adapter with same-named session and user tables, a non-binary `secretHash` column, or a `createdAt`/`lastVerifiedAt` column that does not map to a `Date` throws an `AdapterError` with code `INVALID_OPTIONS`.

Inserting or updating a user into a taken unique value throws an `AdapterError` with code `UNIQUE_VIOLATION`, with `fields` (the attributes that collided, PostgreSQL and SQLite) and `constraint` (the key name, PostgreSQL and MySQL) when the database reports them. Inserting a user with an id that is already in use throws `ID_COLLISION` instead, and inserting a session for a user that does not exist (when the foreign key is enforced) throws `FOREIGN_KEY_VIOLATION`. The adapter recognizes the error shapes of bun:sqlite, better-sqlite3, libsql, Cloudflare D1, pg, postgres.js and mysql2 (by `code`, `extendedCode`, `errno`, and as a last resort the message), including errors wrapped in a `cause` chain.

Unique lookups use the database's own comparison rules. MySQL's default collations are case-insensitive, so `getBy("username", "Alice")` also matches `alice` there, while PostgreSQL and SQLite compare case-sensitively. Normalize values (for example, lowercase usernames) before storing and looking them up if you need the same behavior everywhere.

## Table schema

Your session and user tables **must** include the base columns below. Any other column is a custom attribute, inferred into your types. The base columns are matched by their **JS property name** (`secretHash`), not the SQL column name (`secret_hash`).

| Session table    | Property type | SQLite                                | PostgreSQL                           | MySQL                                            |
| ---------------- | ------------- | ------------------------------------- | ------------------------------------ | ------------------------------------------------ |
| `id`             | `string`      | `text` (PK)                           | `text` (PK)                          | `varchar` (PK)                                   |
| `userId`         | `string`      | `text` (FK → users)                   | `text` (FK → users)                  | `varchar` (FK → users)                           |
| `secretHash`     | `Uint8Array`  | `blob({ mode: "buffer" })`            | `bytea`                              | `blob({ mode: "buffer" })`                       |
| `createdAt`      | `Date`        | `integer({ mode: "timestamp" })`      | `timestamp({ withTimezone: true })`  | `datetime({ mode: "date", fsp: 3 })`             |
| `lastVerifiedAt` | `Date`        | `integer({ mode: "timestamp" })`      | `timestamp({ withTimezone: true })`  | `datetime({ mode: "date", fsp: 3 })`             |

| User table | Property type | Column                |
| ---------- | ------------- | --------------------- |
| `id`       | `string`      | `text` / `varchar` PK |

`secretHash` **must be binary**. The hash is compared byte by byte, so a text column (base64 or hex) can never match. The adapter checks this when it is constructed and throws an `AdapterError` with code `INVALID_OPTIONS` for a text column, and for `createdAt`/`lastVerifiedAt` columns that are not in `Date` mode.

### SQLite

```ts
import { blob, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
    id: text("id")
        .primaryKey()
        .$default(() => crypto.randomUUID()),
    username: text("username").notNull().unique(),
    // ... custom attributes (passwordHash, etc.)
});

export const sessions = sqliteTable(
    "sessions",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
        createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
        lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
        // ... custom attributes (ipAddress, userAgent, etc.)
    },
    (t) => [
        index("sessions_user_id_idx").on(t.userId),
        index("sessions_last_verified_at_idx").on(t.lastVerifiedAt),
    ],
);
```

`integer({ mode: "timestamp" })` stores whole **seconds**, so the millisecond part of `lastVerifiedAt` is dropped. This can expire a session up to a second early: a session refreshed at `00:00:00.900` with a ten-second timeout expires at `00:00:10.000`, 900 ms before the full timeout. Use `mode: "timestamp_ms"` when expiry must be exact to the millisecond.

### PostgreSQL

```ts
import { bytea, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const sessions = pgTable(
    "sessions",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        secretHash: bytea("secret_hash").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
        lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }).notNull(),
    },
    (t) => [
        index("sessions_user_id_idx").on(t.userId),
        index("sessions_last_verified_at_idx").on(t.lastVerifiedAt),
    ],
);
```

### MySQL

```ts
import { blob, datetime, index, mysqlTable, varchar } from "drizzle-orm/mysql-core";

export const sessions = mysqlTable(
    "sessions",
    {
        id: varchar("id", { length: 64 }).primaryKey(),
        userId: varchar("user_id", { length: 64 })
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
        createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull(),
        lastVerifiedAt: datetime("last_verified_at", { mode: "date", fsp: 3 }).notNull(),
    },
    (t) => [
        index("sessions_user_id_idx").on(t.userId),
        index("sessions_last_verified_at_idx").on(t.lastVerifiedAt),
    ],
);
```

Use `DATETIME(3)` or `TIMESTAMP(3)` (millisecond precision) and connect with **`timezone: "Z"`** so dates are read and written as UTC:

```ts
import { createPool } from "mysql2/promise";

const pool = createPool({ uri: process.env.DATABASE_URL, timezone: "Z" });
```

Without it, mysql2 uses the machine's local time zone, `lastVerifiedAt` is shifted by the server offset, and sessions expire early or late.

### Foreign key and indexes

- **`ON DELETE CASCADE` on `sessions.userId`.** Sessions whose user row was deleted without cascading can never validate (the join finds no user) and are not cleaned up automatically, so they pile up as orphaned rows.
- **Index `sessions.userId`.** It is used to list and delete all of a user's sessions (`listByUserId`, `invalidateAll`). Without it those operations scan the table. Lookups by session id, such as `validateToken` and signing out one session, use the primary key.
- **Index `sessions.lastVerifiedAt`** if you use `nyx.session.invalidateExpiredSessions`. The sweep deletes rows with `lastVerifiedAt <= cutoff`, and without an index it scans and locks the whole table on every run.

### Unique attributes

`nyx.user.getBy(key, value)` works for the non-primary columns of the users table that are unique **on their own**:

- a column declared with `.unique()`;
- the only column of a unique index or unique constraint.

Composite unique keys (`unique().on(a, b)`) and partial unique indexes (with a `where`) are ignored, since they do not make one column unique. Any other key throws an `AdapterError` with code `INVALID_UNIQUE_KEY`.

## Type inference

The adapter automatically infers your custom attribute types from the drizzle table definitions, so no manual type annotations are needed.

## Table types

The package exports table type helpers for each dialect:

```ts
import type {
    SQLiteSessionTable, SQLiteUserTable,
    PgSessionTable,    PgUserTable,
    MySQLSessionTable, MySQLUserTable,
} from "@nyx-auth/drizzle-adapter";
```

Use them to annotate table variables when you need to define reusable type utilities or constrain generic functions that operate on session/user tables.
