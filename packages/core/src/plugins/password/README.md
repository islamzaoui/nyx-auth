# Password plugin

Password sign-in for [nyx-auth](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core), with an email, a username, a phone number or any other unique column. Needs no tables of its own, and works in every runtime.

## Contents

- [Setup](#setup)
- [Usage](#usage)
- [Hashers](#hashers)
- [Errors and logs](#errors-and-logs)
- [Security](#security)

## Setup

Add a text column for the hash to your users table. Make it nullable if some users sign in another way. Each identifier must be a unique text column:

```ts
export const users = snakeCase.table("users", (t) => ({
	id: t.text().primaryKey(),
	email: t.text().notNull().unique(),
	username: t.text().unique(),
	passwordHash: t.text(),
}));
```

```ts
import { Nyx } from "@nyx-auth/core";
import { password } from "@nyx-auth/core/plugins";

export const nyx = new Nyx({
	plugins: [password({ identifiers: ["email", "username"], hashField: "passwordHash" })],
	// ...
});
```

| Option        | Type             | Default           |
| ------------- | ---------------- | ----------------- |
| `identifiers` | column names     | (required)        |
| `hashField`   | column name      | (required)        |
| `hasher`      | `PasswordHasher` | `webCryptoHasher` |

Everything is inferred. A column that is missing from your table, or doesn't hold text, is a type error. Whether it is unique is only checked when it is used.

## Usage

```ts
// Sign up
const passwordHash = await nyx.auth.password.hash(password);
const user = await nyx.user.create({ email, username, passwordHash });

// Sign in
const verified = await nyx.auth.password.verify("email", email, password);
if (!verified) {
	return; // invalid credentials
}
const { token } = await nyx.session.create(verified.userId, { ipAddress, userAgent });
```

`verify` returns `{ userId }`, or `null` if the user is unknown, has no password or the password is wrong. It never creates a session, so you can check anything else first, such as a second factor or a verified email.

Identifiers are compared as they are stored. To ignore case, normalize them in your validation or with the [`user.normalize`](https://github.com/islamzaoui/nyx-auth/tree/main/packages/core#looking-up-by-a-unique-field) option of nyx-auth.

### Changing a password

```ts
await nyx.user.updateAttributes(userId, { passwordHash: await nyx.auth.password.hash(newPassword) });
await nyx.session.invalidateAll(userId); // sign out everywhere
const { token } = await nyx.session.create(userId, { ipAddress, userAgent }); // stay signed in here
```

Verify the current password first, or a reset token.

## Hashers

The default `webCryptoHasher` uses the Web Crypto API: PBKDF2-HMAC-SHA256 with the 600,000 iterations [recommended by OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). They are split into 6 chained rounds of 100,000, the most that Cloudflare Workers allows per call, so other PBKDF2 libraries can't verify its hashes. Hashing takes tens of milliseconds of CPU time, which can exceed the limit of the smallest serverless plans.

Argon2id resists cracking better. Use it if your runtime has it, by passing any object with `hash(password)` and `verify(password, hash)`:

```ts
password({
	identifiers: ["email"],
	hashField: "passwordHash",
	hasher: {
		hash: (password) => Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 }),
		verify: (password, hash) => Bun.password.verify(password, hash),
	},
});
```

> [!WARNING]
> Some libraries, such as `@node-rs/argon2`, take the hash first. Types can't catch the difference: wrap them with `verify: (password, hash) => verify(hash, password)`.

### Switching hashers

Existing hashes can only be verified by the hasher that created them, so keep it for those:

```ts
import { type PasswordHasher, webCryptoHasher } from "@nyx-auth/core/plugins";

const hasher: PasswordHasher = {
	hash: argon2id.hash,
	verify: (password, hash) => (hash.startsWith("$argon2id$") ? argon2id : webCryptoHasher).verify(password, hash),
};
```

## Errors and logs

Invalid credentials return `null`. Failures throw a `NyxError`:

| `code`             | Meaning                                                                    |
| ------------------ | -------------------------------------------------------------------------- |
| `FIELD_NOT_UNIQUE` | An identifier is not a unique column                                       |
| `ADAPTER_ERROR`    | The database failed                                                        |
| `PLUGIN_ERROR`     | The plugin failed. The `cause` is a `NyxPluginError` with one of the below |

| `cause.code`         | Meaning                                                                               |
| -------------------- | ------------------------------------------------------------------------------------- |
| `HASHER_FAILED`      | The hasher threw. `cause.cause` is its error                                          |
| `INVALID_HASH`       | `webCryptoHasher` was given a hash created by another hasher                          |
| `UNKNOWN_IDENTIFIER` | `verify` was called with an identifier that isn't configured, which the types prevent |

The `logger` of nyx-auth receives the reason a password was rejected at the `debug` level, with the id of the user if there is one. Identifiers, passwords and hashes are never logged.

## Security

An unknown user, a user without a password and a wrong password take the same work: `verify` checks a dummy hash when there is no real one. After changing hashers or their parameters, users with an older hash can still be told apart by the response time.

The rest is up to your app:

- **Rate limit sign-in per account,** and sign-up per IP address, since hashing is slow on purpose.
- **Limit the password length,** e.g. to 100 characters. bcrypt ignores everything after 72 bytes.
- **Answer every `null` with the same message,** such as "Invalid email or password".
- **Leave the hash out of `mapUserAttributes`,** so it never reaches a client.

See the [Hono + Drizzle example](https://github.com/islamzaoui/nyx-auth/tree/main/examples/hono-drizzle) for a complete app.

## License

[MIT](https://github.com/islamzaoui/nyx-auth/blob/main/LICENSE)
