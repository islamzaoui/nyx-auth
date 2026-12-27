# @nyx-auth/adapter-drizzle

[![npm version](https://img.shields.io/npm/v/@nyx-auth/adapter-drizzle)](https://www.npmjs.com/package/@nyx-auth/adapter-drizzle)
[![License](https://img.shields.io/npm/l/@nyx-auth/adapter-drizzle)](https://github.com/islamzaoui/nyx-auth/blob/main/LICENSE)

[Drizzle ORM](https://orm.drizzle.team) adapter for [`@nyx-auth/core`](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core). Supports SQLite, PostgreSQL and MySQL, and infers your session and user types from your tables.

## Contents

- [Installation](#installation)
- [Define your tables](#define-your-tables)
- [Create the adapter](#create-the-adapter)
- [Tables for plugins](#tables-for-plugins)
- [Transactions](#transactions)
- [Table requirements](#table-requirements)
- [Indexes](#indexes)
- [Unique lookups](#unique-lookups)
- [Database notes](#database-notes)
- [Types](#types)

## Installation

```bash
bun add @nyx-auth/core @nyx-auth/adapter-drizzle drizzle-orm@1.0.0-rc.6
# or: npm install @nyx-auth/core @nyx-auth/adapter-drizzle drizzle-orm@1.0.0-rc.6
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
| SQLite     | `sqliteAdapter`   | `@nyx-auth/adapter-drizzle/sqlite`   |
| PostgreSQL | `postgresAdapter` | `@nyx-auth/adapter-drizzle/postgres` |
| MySQL      | `mysqlAdapter`    | `@nyx-auth/adapter-drizzle/mysql`    |

See the [`@nyx-auth/core` README](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core#readme) for how to use the instance, or the [Hono + Drizzle example](https://github.com/islamzaoui/nyx-auth/tree/main/examples/hono-drizzle) for a complete app.

## Tables for plugins

Some plugins store data in a table of their own. Pass it along with the others, under any name, and give that name to the plugin:

```ts
sqliteAdapter({ db, tables: { sessions, users, accounts } });
```

The plugin tells which columns it needs, and a table that doesn't match is a type error. You can add more, as long as they are nullable or have a default. Plugins can only query the tables they are given the name of, and never `sessions` and `users`.

## Transactions

[`nyx.transaction`](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core#transactions) works with every driver, and starts over after a conflict or a deadlock. How it works depends on the driver:

| Drivers                                                                                    | How changes are saved                                    |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| PostgreSQL, MySQL and asynchronous SQLite drivers, such as libSQL                          | In a transaction of the database                         |
| Synchronous SQLite drivers: `bun:sqlite`, `better-sqlite3`, `node:sqlite`, Durable Objects | All at once when the callback resolves, in a transaction |
| Without transactions: Cloudflare D1, `neon-http`, `xata-http`, and proxies                 | One by one, and undone one by one if the callback throws |

- **With synchronous SQLite drivers,** nothing stays open while the callback waits, so your own queries on `db` are never part of a transaction by accident. Each query repeats the previous changes of the transaction, so it gets slower as they add up: keep it to a few hundred queries. `createMany` counts as one per 30,000 values with `bun:sqlite` and `better-sqlite3`, 999 with the others, and 100 in Durable Objects.
- **Without transactions,** other requests can see changes before they are undone, and some are kept if the process stops halfway or if undoing one fails, which is logged. Rows deleted by `ON DELETE CASCADE` don't come back either, such as a user's rows in the tables of plugins. Use a driver with transactions if that matters.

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
- **All tables must be different.** Passing the same one twice throws. They can share a name in different schemas.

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

With `drizzle-orm/sqlite-proxy`, set the `codecs` option to those of the driver behind the proxy, e.g. `d1Codecs` from `drizzle-orm/d1`. Drizzle returns dates as numbers otherwise, which breaks sessions.

### MySQL

MySQL has no `RETURNING`, so inserted rows are read back, in a transaction if the driver has them.

Some drivers, such as Bun's, don't count rows that already have the new values, so the `count` of a plugin's `updateMany` leaves them out.

## Types

Types for the tables each factory accepts, exported from the same entry point, e.g. to constrain your own generic functions:

| Database   | Sessions             | Users             | Others              |
| ---------- | -------------------- | ----------------- | ------------------- |
| SQLite     | `SQLiteSessionTable` | `SQLiteUserTable` | `SQLitePluginTable` |
| PostgreSQL | `PgSessionTable`     | `PgUserTable`     | `PgPluginTable`     |
| MySQL      | `MySQLSessionTable`  | `MySQLUserTable`  | `MySQLPluginTable`  |

## License

[MIT](https://github.com/islamzaoui/nyx-auth/blob/main/LICENSE)
