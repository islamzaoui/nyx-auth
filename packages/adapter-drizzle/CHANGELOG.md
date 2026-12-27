## @nyx-auth/adapter-drizzle@0.5.0

### Minor Changes

- breaking: rename `@nyx-auth/drizzle-adapter` to `@nyx-auth/adapter-drizzle`, and support transactions and tables for plugins ([#18](https://github.com/islamzaoui/nyx-auth/pull/18))

  To migrate, run `bun remove @nyx-auth/drizzle-adapter && bun add @nyx-auth/adapter-drizzle`, update `@nyx-auth/core` along with it, and change your imports, e.g. `@nyx-auth/drizzle-adapter/sqlite` to `@nyx-auth/adapter-drizzle/sqlite`. The adapter functions are used the same way.
  - `nyx.transaction` works with every driver. Those without transactions, such as Cloudflare D1, undo the changes one by one if the callback throws.
  - `tables` accepts the tables of plugins, along with `sessions` and `users`.
  - MySQL drivers without transactions can now insert.

## @nyx-auth/drizzle-adapter@0.4.0

### Minor Changes

- breaking: replace `DrizzleAdapter` with one entry point per database and require drizzle-orm `1.0.0-rc.6` ([#14](https://github.com/islamzaoui/nyx-auth/pull/14))

  The root `@nyx-auth/drizzle-adapter` import is removed, so that apps only bundle the code of the database they use. The arguments are unchanged:
  - `DrizzleAdapter.sqlite` is now `sqliteAdapter` from `@nyx-auth/drizzle-adapter/sqlite`
  - `DrizzleAdapter.postgres` is now `postgresAdapter` from `@nyx-auth/drizzle-adapter/postgres`
  - `DrizzleAdapter.mysql` is now `mysqlAdapter` from `@nyx-auth/drizzle-adapter/mysql`

  The table types, such as `SQLiteSessionTable`, are exported from the same entry points.

  Update `drizzle-orm` to exactly `1.0.0-rc.6`, and `@nyx-auth/core` along with this package.

  The adapter also supports `nyx.user.findUnique` on the unique columns of your users table, and session and user tables with the same name in different schemas.

## @nyx-auth/drizzle-adapter@0.3.1

### Fixed attribute nullability inference

- Fixed `select` attribute inference to use the table's `$inferSelect`, so nullable columns resolve to `T | null` instead of `T`
- Replaced hand-rolled `insert` attribute inference with the table's `$inferInsert`, preserving required vs optional fields (including columns with defaults or `$default` runtime defaults)

## @nyx-auth/drizzle-adapter@0.3.0

### Upgrade to drizzle-orm v1 Release Candidate

- Pinned `drizzle-orm` and `drizzle-kit` to the exact `1.0.0-rc.4` release in the workspace catalog for both the adapter and the hono-drizzle example
- Adapted to the v1 type renames: `PgAsyncDatabase`, `MySqlAsyncDatabase`, and `SQLiteAsyncDatabase` in the `DrizzleAdapterConfig` unions and driver factories
- Updated the `PgColumn`, `MySqlColumn`, and `SQLiteColumn` config shapes used by `AttributeColumn`, `BaseColumns`, and `UserBaseColumns` for the new v1 column config (dropped `columnType`/`baseColumn`, added `identity`)
- Removed the example's `pushSQLiteSchema` setup (dropped in v1) in favor of inline DDL through `db.$client.executeMultiple`

## @nyx-auth/drizzle-adapter@0.2.0

### Follow the updated core adapter contract

- Changed `deleteSessionById` and `deleteSessionsByUserId` to return whether a row was deleted
- Removed `findSessionById` from the adapter
- Normalized MySQL affected-row reporting across mysql2 tuple and PlanetScale-style object results

### More robust MySQL inserts

- Wrapped MySQL session and user inserts in a transaction with a read-back, since MySQL has no `RETURNING`

### Validation & docs

- Added a constructor check that rejects sessions and users tables with the same name
- Documented driver support, recommended `userId` index, and `ON DELETE CASCADE` behavior in the README
- Documented a recommended `lastVerifiedAt` index for `deleteExpiredSessions` sweeps

### Expired session cleanup & hash type guard

- Added `deleteExpiredSessions(olderThan)` to the adapter, deleting sessions whose `lastVerifiedAt` is at or before the cutoff and returning the deleted count
- Updated the non-binary `secretHash` check to fail closed: a session stored with a TEXT `secretHash` column is treated as invalid instead of surfacing an `AdapterError`, which an attacker could otherwise use to probe which session ids exist

### Error wrapping via `.catch()`

- Reorganized the MySQL, PostgreSQL and SQLite driver methods to wrap failures with `.catch()` instead of `try/catch`

### User table support & session-user join

- Added `users` table support across all three drivers (SQLite, PostgreSQL, MySQL)
- Implemented user CRUD operations: `insertUser`, `findUserById`, `updateUserbyId`, `deleteUserById`
- Implemented `findSessionWithUserById` using `INNER JOIN` for combined session+user lookup
- Exported user table type helpers: `SQLiteUserTable`, `PgUserTable`, `MySQLUserTable`
- Updated static factory methods to require `tables: { sessions, users }`
- Added comprehensive README with table schema examples and type inference guide

## @nyx-auth/drizzle-adapter@0.1.0

### Initial Release of the official drizzle adapter for nyx-auth

- Supports MySQL, PostgreSQL, and SQLite drivers
- Exports `mysql`, `postgresql`, and `sqlite` adapter factories
