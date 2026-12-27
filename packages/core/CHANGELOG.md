## @nyx-auth/core@0.4.0

### Minor Changes

- breaking: add plugins, transactions and a password plugin, and simplify the `Adapter` contract ([#18](https://github.com/islamzaoui/nyx-auth/pull/18))

  Custom adapters have to be rewritten: an `Adapter` now has simple operations for each table, and an optional `transaction`. See [Custom adapters](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core#custom-adapters).

  New features:
  - The `plugins` option adds plugins, whose methods are in `nyx.auth`. You can also [write your own](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core#custom-plugins).
  - The `password` plugin, from `@nyx-auth/core/plugins`, signs users in with a password and an email, username or other identifier.
  - `nyx.transaction` saves everything done in its callback, or nothing if it throws.
  - `user.normalize` normalizes user attributes, such as emails, wherever they are written or looked up.

- feat: add access tokens, short-lived JWTs that are verified without the database ([#16](https://github.com/islamzaoui/nyx-auth/pull/16))

  Set the `session.accessToken` option to enable them. The session token then acts as the refresh token, with no changes to your tables or adapter:

  ```ts
  const { token: refreshToken, value } = await nyx.session.create(userId, attributes);
  const accessToken = await nyx.session.createAccessToken(value);

  await nyx.session.verifyAccessToken(accessToken); // the session, or `null`
  await nyx.session.refresh(refreshToken); // `{ accessToken, session }`, or `null`
  ```

  An access token can't be revoked before it expires, after 5 minutes by default.

## @nyx-auth/core@0.3.0

### Minor Changes

- breaking: throw typed `NyxError`s, nest the user in the session, and add unique user lookups, absolute timeouts and logging ([#14](https://github.com/islamzaoui/nyx-auth/pull/14))

  To migrate:
  - **Errors are thrown instead of returned.** Replace `instanceof UnexpectedError` checks on results with `try`/`catch`. `UnexpectedError` is replaced by `NyxError`, whose `code` tells what went wrong, e.g. `NyxError.is("USER_ALREADY_EXISTS", error)`.
  - **`validateToken` returns the session itself**, or `null`, with the user in `session.user`. `session.userId` is removed: use `session.user.id`.
  - **`$infer` is removed.** Use `InferSession<typeof nyx>` and `InferUser<typeof nyx>`.
  - **`session.now` is removed.** Control the system clock in tests instead.
  - **Mappers can't return keys set by nyx-auth**: `id`, `createdAt`, `lastVerifiedAt` and `user` for sessions, `id` for users.
  - **`session.create` throws `USER_NOT_FOUND`** if the user does not exist.
  - **Custom adapters** must throw `AdapterError` instead of returning it, implement `findUserByUnique`, and accept `{ lastVerifiedAt?, createdAt? }` cutoffs in `deleteExpiredSessions`.

  New features:
  - `nyx.user.findUnique` looks users up by a unique field, such as their email.
  - `nyx.user.raw` reads users without `mapUserAttributes`, e.g. to verify a password hash. `InferRawUser` is its type.
  - `session.absoluteTimeout` expires sessions at a fixed time after their creation. Set alone, it replaces the default inactivity timeout.
  - `logger` receives failed best-effort writes and the reasons session tokens are rejected.

  Session secrets now have more entropy. Existing session tokens stay valid.

## @nyx-auth/core@0.2.0

### Namespaced API & user management

- Reorganized core into namespaced `nyx.session.*` and `nyx.user.*` APIs
- Added the `nyx.user` API: `create`, `get`, `updateAttributes`, `delete` and `$infer`
- Added `$infer` type getter to `nyx.session`

### Security hardening of session validation

- Made `validateToken` timing-safe by comparing against a fixed dummy hash, equalizing the hashing work of the "session not found" and "wrong secret" paths
- Added session token format validation before any database lookup
- Increased session id/secret length to 32 bytes
- Narrowed the session-id existence timing oracle: the dummy-hash comparison equalizes hashing work, though the database lookup cost still differs between found and missing sessions

### Required attribute mappers

- Made `session.mapSessionAttributes` and `user.mapUserAttributes` required — they strip sensitive columns (e.g. `passwordHash`) from the values exposed to the application
- Stripped reserved columns (`id`, `userId`, `secretHash`, `createdAt`, `lastVerifiedAt`) from session and user inserts

### Adapter contract changes

- Removed `findSessionById` from the `Adapter` interface — only the session+user join is used
- Changed `deleteSessionById` and `deleteSessionsByUserId` to return whether a row was deleted
- Changed `nyx.session.invalidate` and `invalidateAll` to return `boolean`
- Removed `nyx.session.get`

### Validation & docs

- Added `session.now` option to inject the clock for deterministic time in tests
- Added `TimeSpan` constructor validation for non-finite values and millisecond overflow
- Added `Nyx` constructor validation for `inactivityTimeout` and `activityCheckInterval` values
- Documented the full API with JSDoc
- Documented that `nyx.session.updateAttributes` ignores `undefined` fields — pass `null` to clear a column

### Session expiration sweep

- Added `nyx.session.invalidateExpiredSessions` to delete sessions that have exceeded the inactivity timeout

### Error wrapping via `.catch()`

- Reorganized `validateToken`, `invalidate`, `invalidateExpiredSessions` and `invalidateAll` to wrap failures with `.catch()` instead of `try/catch`

### Namespaced API & user management

- Reorganized core into namespaced `nyx.session.*` and `nyx.user.*` APIs
- Added user management (`create`, `get`, `updateAttributes`, `delete`)
- Added `DatabaseUser` interface to adapter contract
- Added `findSessionWithUserById` to adapter interface
- `validateToken` now returns `{ session, user }` combined object
- Extracted `UnexpectedError` into dedicated module with direct `cause` constructor
- Extracted crypto utilities (`generateSessionId`, `hashSecret`, `constantTimeEqual`) into `utils/crypto.ts`
- Renamed `$inferSession` to `nyx.session.$infer` and added `nyx.user.$infer`
- Expanded README with full API reference, error handling, and custom adapter guide

## @nyx-auth/core@0.1.0

### Replace module augmentation with generics

- Use generics instead of module augmentation to define session attributes.
- Fix usage section in README.md

### Refactor nyx types and mapper for better DX & add updateSessionAttributes method

- Refactored `Attributes` to a `{ select, insert }` generic shape and updated `Adapter`, `DatabaseSession`, `Session`, and related types accordingly
- Renamed `getSessionAttributes` to `mapSessionAttributes` for clarity
- Added `$inferSession` type inference getter
- Added `updateSessionAttributes(sessionId, attributes)` method
- `createSession` now returns `{ token, value: Session<Select> }` instead of `SessionWithToken`
- Exported `AdapterError` and `Attributes` from package entry
- Updated README example to reflect new API

## @nyx-auth/core@0.0.1

### Initial version

Reimplemented the structure of [lucia v3](https://github.com/lucia-auth/lucia/tree/v3) with the functionality of [Inactivity timeout sessions](https://lucia-auth.com/sessions/inactivity-timeout) plus few personal preferences.
