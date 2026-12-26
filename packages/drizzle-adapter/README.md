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
import { Nyx } from "@nyx-auth/core";
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";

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
import { Nyx } from "@nyx-auth/core";
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";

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
import { Nyx } from "@nyx-auth/core";
import { DrizzleAdapter } from "@nyx-auth/drizzle-adapter";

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

### Table names

The session and user tables must be **two different tables**. Passing the same table
for both is rejected at construction. They can share a name if they are in different
schemas.

### Driver support

- **MySQL**: inserting sessions/users is done inside a transaction (to read the
  row back, since MySQL has no `RETURNING`). This requires a
  transaction-capable driver such as `mysql2` or PlanetScale; proxy-style
  drivers without transaction support cannot insert.
- **Delete result reporting** (`invalidate` / `invalidateAll` return values)
  works with both mysql2-style tuple results and PlanetScale-style object
  results.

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
not cleaned up until `nyx.session.invalidateExpiredSessions` removes them.
`nyx.user.delete` doesn't depend on it, as it deletes the sessions first.

SQLite only enforces foreign keys, including cascades, when they are enabled on
the connection. Some drivers, such as `bun:sqlite`, leave them off, so enable them
when connecting:

```ts
db.$client.run("PRAGMA foreign_keys = ON"); // bun:sqlite
```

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

### Unique columns

`nyx.user.findUnique` and `nyx.user.raw.findUnique` accept the columns that are unique on their own: the primary key, and columns with `.unique()` or a single-column `unique()` constraint or `uniqueIndex()`. They are read from the table definition, so there is nothing to configure.

Drizzle's types don't record which columns are unique, so every column is autocompleted and the others throw when called. Composite, partial and expression indexes (e.g. on `lower(email)`) don't count, as they allow several users with the same value.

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

Index the session table's `userId` column — it is used to delete all of a user's sessions, so without an index `nyx.session.invalidateAll`, `nyx.user.delete` and cascading deletes scan the whole table. `validateToken` and `invalidate` look rows up by primary key and don't need it. MySQL (InnoDB) already creates this index for the foreign key:

```ts
import { index, sqliteTable } from "drizzle-orm/sqlite-core";

sqliteTable(
	"sessions",
	{
		// ...columns
	},
	(t) => [index("sessions_user_id_idx").on(t.userId), index("sessions_last_verified_at_idx").on(t.lastVerifiedAt)]
);
```

Also index the session table's `lastVerifiedAt` column if you use `nyx.session.invalidateExpiredSessions` — the sweep deletes rows with `lastVerifiedAt <= cutoff`, and without an index it scans the whole table on every run. With `session.absoluteTimeout`, the sweep compares `createdAt`, so index that column too, or instead if `session.inactivityTimeout` is not set. Depending on the database, it can also lock more rows than it deletes.

## Type inference

The adapter automatically infers your custom attribute types from the drizzle table definitions, so no manual type annotations are needed. Writes follow the table's insert type: nullable columns and columns with a default are optional, and generated columns can't be written.

Tables whose base columns are missing, nullable or of the wrong type are rejected at compile time.

## Table types

The package exports table type helpers for each dialect:

```ts
import type {
	MySQLSessionTable,
	MySQLUserTable,
	PgSessionTable,
	PgUserTable,
	SQLiteSessionTable,
	SQLiteUserTable,
} from "@nyx-auth/drizzle-adapter";
```

Use them to annotate table variables when you need to define reusable type utilities or constrain generic functions that operate on session/user tables.
