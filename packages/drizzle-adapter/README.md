# @nyx-auth/drizzle-adapter

Drizzle ORM adapter for [@nyx-auth/core](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core).

## Installation

```bash
bun add @nyx-auth/drizzle-adapter @nyx-auth/core "drizzle-orm@1.0.0-rc.4"
```

> [!IMPORTANT]
> The adapter targets the drizzle-orm **v1** API, which is currently in release
> candidate. Pin the exact `1.0.0-rc.x` version you install — RC releases can
> change type signatures between patches. Do not use the v0.x line.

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

### Constructor

The static factory methods are the recommended approach, but you can also use the constructor directly:

```ts
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";

const adapter = new DrizzleAdapter({
    dialect: "sqlite", // "sqlite" | "postgres" | "mysql"
    db,
    tables: { sessions, users },
});
```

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

When a database operation fails, the adapter throws. The error is passed through to the core library and your code unchanged, so catch it where you call `nyx.session.*` or `nyx.user.*`.

`findUserByUniqueAttribute(key, value)` (behind `nyx.user.getBy`) throws an `AdapterError` with code `INVALID_UNIQUE_KEY` for a key that is not a unique, non-primary column of the users table. This includes the primary key and columns that are only part of a composite unique key. If an inserted row cannot be read back, the adapter throws an `AdapterError` with code `INSERT_NOT_RETURNED`. Constructing the adapter with same-named session and user tables throws an `AdapterError` with code `INVALID_OPTIONS`.

Unique lookups use the database's own comparison rules. MySQL's default collations are case-insensitive, so `getBy("username", "Alice")` also matches `alice` there, while PostgreSQL and SQLite compare case-sensitively. Normalize values (for example, lowercase usernames) before storing and looking them up if you need the same behavior everywhere.

## Table schema

Your session and user tables **must** include the following base columns. Additional custom attributes are optional.

### Session table (SQLite example)

```ts
import { blob, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const sessions = sqliteTable("sessions", {
    id: text("id").primaryKey(),
    userId: text("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
    secretHash: blob("secret_hash", { mode: "buffer" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    lastVerifiedAt: integer("last_verified_at", { mode: "timestamp" }).notNull(),
    // ... custom attributes
});
```

The `onDelete: "cascade"` reference is important: sessions whose user row was
deleted without cascading can never validate (the join finds no user) and are
not cleaned up automatically — they'd accumulate as orphaned rows.

### User table (SQLite example)

```ts
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
    id: text("id")
        .primaryKey()
        .$default(() => crypto.randomUUID()),
    // ... custom attributes (email, passwordHash, etc.)
});
```

### Base columns reference

| Session table    | Type                    |
| ---------------- | ----------------------- |
| `id`             | `text` (PK)             |
| `userId`         | `text` (FK → user)      |
| `secretHash`     | `blob` / `Uint8Array`   |
| `createdAt`      | `timestamp` / `integer` |
| `lastVerifiedAt` | `timestamp` / `integer` |

| User table | Type        |
| ---------- | ----------- |
| `id`       | `text` (PK) |

For PostgreSQL and MySQL, use the corresponding column types from `drizzle-orm/pg-core` and `drizzle-orm/mysql-core`.

### Recommended indexes

Index the session table's `userId` column — it is used to delete all of a user's sessions and to join sessions with users, so leaving it unindexed causes a table scan on every `validateToken` call and every sign-out:

```ts
import { index, sqliteTable } from "drizzle-orm/sqlite-core";

sqliteTable(
    "sessions",
    {
        // ...columns
    },
    (t) => [
        index("sessions_user_id_idx").on(t.userId),
        index("sessions_last_verified_at_idx").on(t.lastVerifiedAt),
    ],
);
```

Also index the session table's `lastVerifiedAt` column if you use `nyx.session.invalidateExpiredSessions` — the sweep deletes rows with `lastVerifiedAt <= cutoff`, and without an index it scans and locks the whole table on every run.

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
