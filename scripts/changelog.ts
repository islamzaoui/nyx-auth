import { join, relative } from "node:path";

import type { ChangelogEntry, Draft, LogGenerator, PublishPlan, TegamiContext, WorkspacePackage } from "tegami";

/**
 * Renders changelogs as one bullet per change, grouped by bump type:
 *
 * ```md
 * ## @nyx-auth/core@0.3.0
 *
 * ### Minor Changes
 *
 * - feat: something was added ([#12](https://github.com/owner/repo/pull/12))
 *
 * ### Patch Changes
 *
 * - fix: something was fixed ([#13](https://github.com/owner/repo/pull/13))
 * ```
 *
 * Every heading in a `.tegami/*.md` file becomes one bullet, grouped by its
 * depth (`#` major, `##` minor, `###` patch). Text under a heading is
 * indented beneath its bullet.
 */

const GROUPS = [
	[1, "Major Changes"],
	[2, "Minor Changes"],
	[3, "Patch Changes"],
] as const;

/** Trimmed stdout of a command, or nothing if it fails, prints nothing or is not installed. */
function read(cwd: string, command: string, ...args: string[]): string | undefined {
	const path = Bun.which(command);
	if (!path) return undefined;
	const { success, stdout } = Bun.spawnSync([path, ...args], { cwd, stderr: "ignore" });
	const output = success ? stdout.toString().trim() : "";
	return output === "" ? undefined : output;
}

/** Link to the pull request that added the changelog file, or to its commit if there is none. */
function resolveLink(ctx: TegamiContext, entry: ChangelogEntry, repo: string): string {
	const file = relative(ctx.cwd, join(ctx.changelogDir, entry.filename));
	const log = read(ctx.cwd, "git", "log", "--diff-filter=A", "-1", "--format=%H%x00%s", "--", file);
	const [hash, subject = ""] = log?.split("\0") ?? [];
	if (!hash) return "";

	// GitHub knows the pull request however it was merged. Without `gh` or a token, fall
	// back to the `(#123)` that ends a squash-merged subject.
	const pr =
		read(ctx.cwd, "gh", "api", `repos/${repo}/commits/${hash}/pulls`, "--jq", ".[0].number // empty") ?? subject.match(/\(#(\d+)\)\s*$/)?.[1];
	if (pr) return ` ([#${pr}](https://github.com/${repo}/pull/${pr}))`;
	return ` ([${hash.slice(0, 7)}](https://github.com/${repo}/commit/${hash}))`;
}

function renderChanges(ctx: TegamiContext, entries: ChangelogEntry[], repo: string): string {
	const groups = new Map<number, { breaking: boolean; text: string }[]>();

	for (const entry of entries) {
		const link = resolveLink(ctx, entry, repo);

		for (const section of entry.sections) {
			const group = Math.min(Math.max(section.depth, 1), 3);
			const content = section.content ? `\n\n${section.content.replaceAll(/^(?=.)/gm, "  ")}` : "";
			const items = groups.get(group) ?? [];
			items.push({
				breaking: section.title.startsWith("breaking:"),
				text: `- ${section.title}${link}${content}`,
			});
			groups.set(group, items);
		}
	}

	const lines: string[] = [];
	for (const [depth, label] of GROUPS) {
		const items = groups.get(depth);
		if (!items) continue;
		// List breaking changes first, keeping the original order otherwise
		const sorted = [...items.filter((item) => item.breaking), ...items.filter((item) => !item.breaking)];
		lines.push(`### ${label}`, "", sorted.map((item) => item.text).join("\n\n"), "");
	}
	return lines.join("\n").trim();
}

export const formatVersion = (pkg: WorkspacePackage) => (pkg.version ? `${pkg.name}@${pkg.version}` : pkg.name);

/** Generator for each package's `CHANGELOG.md`. */
export function changelogGenerator(repo: string): LogGenerator {
	return {
		generate({ pkg, packageDraft }) {
			return `## ${formatVersion(pkg)}\n\n${renderChanges(this, packageDraft.changelogs ?? [], repo)}`.trim();
		},
	};
}

/** Release notes for the `github` plugin's `release.create` option. */
export function releaseNotes(repo: string) {
	return function (this: TegamiContext, { pkg, plan }: { pkg: WorkspacePackage; plan: PublishPlan }) {
		const changelogs = plan.packages.get(pkg.id)?.changelogs ?? [];
		// Tegami's default notes cover a release without changelogs
		return changelogs.length > 0 ? { notes: renderChanges(this, changelogs, repo) } : {};
	};
}

/** Description of the release pull request, laid out like `changesets/action`'s. */
export function releasePrBody(ctx: TegamiContext, packages: WorkspacePackage[], draft: Draft, repo: string): string {
	return [
		"When you're ready to release, merge this pull request and the packages are published to npm. Changes merged into `main` in the meantime are added to it.",
		"# Releases",
		...packages.flatMap((pkg) => [`## ${formatVersion(pkg)}`, renderChanges(ctx, draft.getPackageDraft(pkg.id)?.changelogs ?? [], repo)]),
	]
		.filter(Boolean)
		.join("\n\n");
}
