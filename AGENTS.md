# Project Configuration

- **Language**: TypeScript
- **Package Manager**: Bun v1.5.0
- **Monorepo Tool**: Turborepo
- **Versioning**: Tegami
- **Type Checking**: `bun check` (`bun typecheck` runs it in every package)
- **Testing**: `bun test` from the root runs every workspace. The packages import each other's build output, so run `bun run build` first after changing one. The MySQL driver tests are skipped unless `TEST_MYSQL_URL` (e.g. `mysql://root:root@localhost:3306?allowPublicKeyRetrieval=true`) is set
- **Linting & Formatting**: Biome (`bun lint` checks, `bun lint:fix` fixes and formats)

---

## Writing changelog files

This repo uses [Tegami](https://tegami.fuma-nama.dev/llms.txt) for versioning. Your job here is only to write changelog files — nothing else about the release/publish flow.

Run `bun tegami` to create one (or write manually). Files go under `.tegami/` as `YYYY-MM-DD-{hash}.md`. See the [changelog format docs](https://tegami.fuma-nama.dev/changelog.md) for full details.

### When to write it

**Leave the changelog for the last commit of the pull request.** The entry sums up the whole PR, so it can only be written once all the changes are done. Don't create or update files under `.tegami/` alongside individual changes or commits: wait until the user says the PR is ready or asks for the changelog, then write it from the full diff against `main` and commit it on its own.

### Entry style

Changelogs render as one bullet per change, grouped under `### Major Changes`, `### Minor Changes` and `### Patch Changes`, each linked to its PR. The renderer lives in `scripts/changelog.ts` and is used for each package's `CHANGELOG.md`, the GitHub release notes and the release PR.

**One pull request, one line.** Sum up the whole PR in a single heading:

```text
---
packages:
  "npm:@nyx-auth/core": minor
---

## feat: add `nyx.session.updateAttributes` to update session attributes
```

The heading's depth picks the group (and the bump, if frontmatter doesn't set one). Keep the frontmatter bump equal to the heading's level:

| Heading | Group / bump  |
| ------- | ------------- |
| `#`     | Major Changes |
| `##`    | Minor Changes |
| `###`   | Patch Changes |

Write the heading as `type: description`: a lowercase prefix, then a short imperative or present-tense sentence, on one line.

| Prefix      | Use for                                    |
| ----------- | ------------------------------------------ |
| `breaking:` | a change users have to adapt to            |
| `feat:`     | a new feature                              |
| `fix:`      | a bug fix                                  |
| `perf:`     | a performance improvement                  |
| `chore:`    | internal or build changes users may notice |
| `docs:`     | documentation                              |

The packages are still `0.x`, so breaking changes are minor bumps: write them as `## breaking: ...`, not `#`. Breaking entries are listed first within their group.

**Optional description.** Most entries need only the heading. When users need more than that, such as how to migrate from a breaking change, add a short description under it. It is rendered indented beneath the bullet, and can contain paragraphs, lists and code blocks, but no headings, since each heading becomes its own entry:

```text
---
packages:
  "npm:@nyx-auth/core": minor
---

## breaking: rename `nyx.session.invalidateAll` to `nyx.session.invalidateByUser`

Replace every `invalidateAll(userId)` call with `invalidateByUser(userId)`. The arguments and return value are unchanged.
```

Don't add PR or commit links yourself. The renderer appends them from the commit that added the file.

### PRs that change several packages

Never list multiple packages in one file: it duplicates the same text into both changelogs. Write **one file per changed package** instead, each with a single heading describing that package's own side of the change:

```text
---
packages:
  "npm:@nyx-auth/adapter-drizzle": minor
---

## feat: support partial session attribute updates
```

Use the Package ID form (`"npm:@nyx-auth/core"`), not plain names or `group:` refs, since both can pull in more than one package.

### Rules

- Frontmatter `packages` lists exactly **one** package
- At most one changelog file per package in a PR
- Exactly one heading in the body: a single-line `type: description`, optionally followed by a short description
- Never edit `.tegami/publish-lock.yaml`, package `CHANGELOG.md` files or package versions directly
