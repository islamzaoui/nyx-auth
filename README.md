# Nyx Auth

[![CI](https://github.com/islamzaoui/nyx-auth/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/islamzaoui/nyx-auth/actions/workflows/ci.yaml)
[![License](https://img.shields.io/github/license/islamzaoui/nyx-auth)](./LICENSE)

> [!IMPORTANT]  
> Nyx implements the session design of Lucia's [`auth_session.ts`](https://github.com/lucia-auth/lucia/blob/main/code/auth_session.ts) behind an adapter-based API inspired by [Lucia v3](https://github.com/lucia-auth/lucia/tree/v3), with a few personal modifications. The API is not stable and may change in the future. Use at your own risk.

## Packages

| Package                                               | Changelog                                          |
| ----------------------------------------------------- | -------------------------------------------------- |
| [nyx-auth](packages/core)                             | [Changelog](packages/core/CHANGELOG.md)            |
| [@nyx-auth/adapter-drizzle](packages/adapter-drizzle) | [Changelog](packages/adapter-drizzle/CHANGELOG.md) |

## Examples

**[hono + drizzle](examples/hono-drizzle)** - An email/password authentication example with access and refresh tokens, using Hono and drizzle.

## Acknowledgements

- [Pilcrow's auth book](https://auth.pilcrowonpaper.com)
- [Lucia](https://lucia-auth.com)

## License

[MIT](./LICENSE)
