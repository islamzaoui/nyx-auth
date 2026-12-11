# Project Configuration

- **Language**: TypeScript
- **Package Manager**: Bun v1.3.13
- **Monorepo Tool**: Turborepo
- **Versioning**: Tegami
- **Linting**: Biome

---

## Writing changelog files

This repo uses [Tegami](https://tegami.fuma-nama.dev/llms.txt) for versioning. Your job here is only to write changelog files — nothing else about the release/publish flow.

Run `bun tegami` to create one (or write manually). Files go under `.tegami/` as `YYYY-MM-DD-{hash}.md`. See the [changelog format docs](https://tegami.fuma-nama.dev/changelog.md) for full details.

### Avoid duplicated entries

Never list multiple packages in one file:

```md
---
packages: ["npm:@nyx-auth/core", "npm:@nyx-auth/drizzle-adapter"]
---
```

This duplicates the same entry text into both changelogs. Instead, if a change spans multiple packages, write **separate files**, each describing that package's own side of the change:

```md
---
packages:
  "npm:@nyx-auth/core": minor
---

## feat: add `updateSessionAttributes(sessionId, attributes)` to `Nyx`
```

```md
---
packages:
  "npm:@nyx-auth/drizzle-adapter": minor
---

## feat: merge partial attributes in `updateSessionById` for the new core API
```

Use the Package ID form (`"npm:@nyx-auth/core"`) — avoid plain names or `group:` refs, since both can pull in more than one package and reintroduce the duplication problem.

### Entry style

Changelogs render as one bullet per change, grouped under `### Major Changes`, `### Minor Changes` and `### Patch Changes`, each linked to its PR. The renderer lives in `scripts/changelog.ts` and is used for both `CHANGELOG.md` and GitHub release notes.

**Every heading is one change** and becomes one bullet. Its depth picks the group (and the bump, if frontmatter doesn't set one):

| Heading | Group / bump |
|---|---|
| `#` | Major Changes |
| `##` | Minor Changes |
| `###` | Patch Changes |

Write the heading as `type: description`: a lowercase prefix, then a short imperative or present-tense sentence. Use one line per change. Don't add a topic heading that lists several changes as bullets.

| Prefix | Use for |
|---|---|
| `breaking:` | a change that needs users to update their code |
| `feat:` | a new feature |
| `fix:` | a bug fix |
| `perf:` | a performance improvement |
| `chore:` | internal, build or packaging changes users may notice |
| `docs:` | documentation |

Packages are still `0.x`, so breaking changes are minor bumps: write them as `## breaking: ...`, not `#`. Breaking entries are listed first within their group. Keep the frontmatter bump equal to the highest heading in the file.

Text under a heading is optional. It's indented under the bullet, so use it only for a short clarification or a list of codes or options:

```md
---
packages:
  "npm:@nyx-auth/core": minor
---

## breaking: `nyx.session.invalidate(userId, sessionId)` requires a `userId`

## feat: add `NyxError` with a typed `code` for errors thrown by nyx-auth itself

- `INVALID_OPTIONS`: invalid `Nyx` options
- `INVALID_TIME_SPAN`: invalid `TimeSpan`

### fix: read the clock after the session lookup in `validateToken`
```

Don't add PR or commit links yourself. The renderer appends them from the commit that added the file: `(#123)` from a squash-merge subject, otherwise the short hash.

### Rules

- Frontmatter `packages` lists exactly **one** package — never multiple
- At least one heading in the body; each heading is a single `type: description` change
- Never edit `.tegami/publish-lock.yaml` or package `CHANGELOG.md` files directly
