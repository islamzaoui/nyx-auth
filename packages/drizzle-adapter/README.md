# @nyx-auth/drizzle-adapter

[![npm version](https://img.shields.io/npm/v/@nyx-auth/drizzle-adapter)](https://www.npmjs.com/package/@nyx-auth/drizzle-adapter)
[![License](https://img.shields.io/npm/l/@nyx-auth/drizzle-adapter)](https://github.com/islamzaoui/nyx-auth/blob/main/LICENSE)

[Drizzle ORM](https://orm.drizzle.team) adapter for [`@nyx-auth/core`](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core). Supports SQLite, PostgreSQL and MySQL, and infers your session and user types from your tables.

## Contents

- [Installation](#installation)
- [Define your tables](#define-your-tables)
- [Create the adapter](#create-the-adapter)
- [Table requirements](#table-requirements)
- [Indexes](#indexes)
- [Unique lookups](#unique-lookups)
- [Database notes](#database-notes)
- [Types](#types)

## Installation

```bash
bun add @nyx-auth/core @nyx-auth/drizzle-adapter drizzle-orm@1.0.0-rc.6
# or: npm install @nyx-auth/core @nyx-auth/drizzle-adapter drizzle-orm@1.0.0-rc.6
```

> [!IMPORTANT]
> The adapter targets drizzle-orm **v1**, which is still a release candidate, and does not support v0.x. Pin the exact version above, as types can change between release candidates.

## Define your tables

You own the tables: add any columns you need next to the base ones. The additional ones below are examples. The file layout matches the [Hono + Drizzle example](https://github.com/islamzaoui/nyx-auth/tree/main/examples/hono-drizzle).

### SQLite

```ts
// src/lib/db/schema.ts
import { index, snakeCase } from "drizzle-orm/sqlite-core";

export const users = snakeCase.table("users", (t) => ({
	// Required fields for the user table
	id: t.text().primaryKey(),
	// Additional user attributes
	email: t.text().notNull().unique(),
	passwordHash: t.text().notNull(),
	createdAt: t
		.integer({ mode: "timestamp" })
		.notNull()
		.$default(() => new Date()),
	updatedAt: t
		.integer({ mode: "timestamp" })
		.notNull()
		.$default(() => new Date())
		.$onUpdate(() => new Date()),
}));

export const sessions = snakeCase.table(
	"sessions",
	(t) => ({
		// Required fields for the session table
		id: t.text().primaryKey(),
		userId: t
			.text()
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		secretHash: t.blob({ mode: "buffer" }).notNull(),
		createdAt: t.integer({ mode: "timestamp" }).notNull(),
		lastVerifiedAt: t.integer({ mode: "timestamp" }).notNull(),
		// Additional session attributes
		ipAddress: t.text().notNull(),
		userAgent: t.text().notNull(),
	}),
	(t) => [index("sessions_user_id_idx").on(t.userId), index("sessions_last_verified_at_idx").on(t.lastVerifiedAt)]
);
```

SQLite only enforces foreign keys when they are enabled on the connection, see [Database notes](#database-notes).

<details>
<summary><strong>PostgreSQL</strong></summary>

```ts
// src/lib/db/schema.ts
import { bytea, index, snakeCase } from "drizzle-orm/pg-core";

export const users = snakeCase.table("users", (t) => ({
	// Required fields for the user table
	id: t.text().primaryKey(),
	// Additional user attributes
	email: t.text().notNull().unique(),
	passwordHash: t.text().notNull(),
	createdAt: t
		.timestamp({ withTimezone: true })
		.notNull()
		.$default(() => new Date()),
	updatedAt: t
		.timestamp({ withTimezone: true })
		.notNull()
		.$default(() => new Date())
		.$onUpdate(() => new Date()),
}));

export const sessions = snakeCase.table(
	"sessions",
	(t) => ({
		// Required fields for the session table
		id: t.text().primaryKey(),
		userId: t
			.text()
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		secretHash: bytea().notNull(),
		createdAt: t.timestamp({ withTimezone: true }).notNull(),
		lastVerifiedAt: t.timestamp({ withTimezone: true }).notNull(),
		// Additional session attributes
		ipAddress: t.text().notNull(),
		userAgent: t.text().notNull(),
	}),
	(t) => [index("sessions_user_id_idx").on(t.userId), index("sessions_last_verified_at_idx").on(t.lastVerifiedAt)]
);
```

</details>

<details>
<summary><strong>MySQL</strong></summary>

```ts
// src/lib/db/schema.ts
import { index, snakeCase } from "drizzle-orm/mysql-core";

export const users = snakeCase.table("users", (t) => ({
	// Required fields for the user table
	id: t.varchar({ length: 255 }).primaryKey(),
	// Additional user attributes
	email: t.varchar({ length: 255 }).notNull().unique(),
	passwordHash: t.text().notNull(),
	createdAt: t
		.timestamp({ fsp: 3 })
		.notNull()
		.$default(() => new Date()),
	updatedAt: t
		.timestamp({ fsp: 3 })
		.notNull()
		.$default(() => new Date())
		.$onUpdate(() => new Date()),
}));

export const sessions = snakeCase.table(
	"sessions",
	(t) => ({
		// Required fields for the session table
		id: t.varchar({ length: 255 }).primaryKey(),
		userId: t
			.varchar({ length: 255 })
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		secretHash: t.blob({ mode: "buffer" }).notNull(),
		createdAt: t.timestamp({ fsp: 3 }).notNull(),
		lastVerifiedAt: t.timestamp({ fsp: 3 }).notNull(),
		// Additional session attributes
		ipAddress: t.text().notNull(),
		userAgent: t.text().notNull(),
	}),
	// InnoDB already indexes the userId foreign key
	(t) => [index("sessions_last_verified_at_idx").on(t.lastVerifiedAt)]
);
```

</details>

## Create the adapter

Connect to your database, e.g. with `bun:sqlite`:

```ts
// src/lib/db/index.ts
import { drizzle } from "drizzle-orm/bun-sqlite";

export const db = drizzle("app.db");

// SQLite ignores foreign keys, including `onDelete`, unless enabled per connection
db.$client.run("PRAGMA foreign_keys = ON");
```

Then pass it to the adapter with your tables:

```ts
// src/lib/nyx.ts
import { Nyx } from "@nyx-auth/core";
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
		// Never expose the password hash to the application layer
		mapUserAttributes: (attributes) => ({
			email: attributes.email,
			createdAt: attributes.createdAt,
			updatedAt: attributes.updatedAt,
		}),
	},
});
```

Each database has its own entry point, so your app only includes the code for the one you use. The factories all take the same arguments:

| Database   | Factory           | Import from                          |
| ---------- | ----------------- | ------------------------------------ |
| SQLite     | `sqliteAdapter`   | `@nyx-auth/drizzle-adapter/sqlite`   |
| PostgreSQL | `postgresAdapter` | `@nyx-auth/drizzle-adapter/postgres` |
| MySQL      | `mysqlAdapter`    | `@nyx-auth/drizzle-adapter/mysql`    |

See the [`@nyx-auth/core` README](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core#readme) for how to use the instance, or the [Hono + Drizzle example](https://github.com/islamzaoui/nyx-auth/tree/main/examples/hono-drizzle) for a complete app.

## Table requirements

These columns are required, under these keys and all `NOT NULL`. Their names in the database are up to you. Tables that don't match are rejected at compile time.

| Table    | Column           | Holds                                                   |
| -------- | ---------------- | ------------------------------------------------------- |
| sessions | `id`             | `string`, primary key                                   |
| sessions | `userId`         | `string`, references the user's `id`                    |
| sessions | `secretHash`     | `Uint8Array` or `Buffer`, in a binary column (not text) |
| sessions | `createdAt`      | `Date`                                                  |
| sessions | `lastVerifiedAt` | `Date`                                                  |
| users    | `id`             | `string`, primary key                                   |

- **Every other column is an attribute.** Nullable columns and those with a default are optional when inserting, and generated columns can't be written.
- **Reference the user with `onDelete: "cascade"`.** `nyx.user.delete` deletes sessions itself, but users deleted any other way would leave theirs behind. Those can never validate, but stay until `nyx.session.invalidateExpiredSessions` removes them.
- **Sessions and users must be different tables.** Passing the same one twice throws. They can share a name in different schemas.

## Indexes

`validateToken` and `invalidate` look sessions up by primary key. These operations scan the whole table without an index:

| Session column   | Used by                                                      | Needed when                                           |
| ---------------- | ------------------------------------------------------------ | ----------------------------------------------------- |
| `userId`         | `session.invalidateAll`, `user.delete` and cascading deletes | Always. MySQL (InnoDB) creates it for the foreign key |
| `lastVerifiedAt` | `session.invalidateExpiredSessions`                          | `inactivityTimeout` applies, as it does by default    |
| `createdAt`      | `session.invalidateExpiredSessions`                          | `absoluteTimeout` is set                              |

Depending on the database, cleaning up without an index can also lock more rows than it deletes.

## Unique lookups

`nyx.user.findUnique` and `nyx.user.raw.findUnique` accept the columns that are unique on their own, read from your table definition:

- the primary key
- columns with `.unique()`
- columns with a single-column `unique()` constraint or `uniqueIndex()`

Any other column throws a `NyxError` with the code `FIELD_NOT_UNIQUE`. That includes composite, partial and expression indexes (e.g. on `lower(email)`), which allow several users with the same value. Drizzle's types don't record which columns are unique, so this is only checked when called.

## Database notes

### SQLite

Some drivers, such as `bun:sqlite`, leave foreign keys off, including cascades. Enable them when connecting, as shown in [Create the adapter](#create-the-adapter).

### MySQL

MySQL has no `RETURNING`, so inserted rows are read back in a transaction. This requires a driver that supports transactions, such as `mysql2` or PlanetScale. Proxy-style drivers without them can't insert.

## Types

Types for the tables each factory accepts, exported from the same entry point, e.g. to constrain your own generic functions:

| Database   | Sessions             | Users             |
| ---------- | -------------------- | ----------------- |
| SQLite     | `SQLiteSessionTable` | `SQLiteUserTable` |
| PostgreSQL | `PgSessionTable`     | `PgUserTable`     |
| MySQL      | `MySQLSessionTable`  | `MySQLUserTable`  |

## License

[MIT](https://github.com/islamzaoui/nyx-auth/blob/main/LICENSE)
