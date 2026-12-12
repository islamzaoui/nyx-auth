import { spawnSync } from "node:child_process";
import { join, relative } from "node:path";
import type { ChangelogEntry, LogGenerator, PublishPlan, TegamiContext, WorkspacePackage } from "tegami";

/**
 * Renders changelogs as one bullet per change, grouped by bump type:
 *
 * ```md
 * ## @nyx-auth/core@0.3.0
 *
 * ### Minor Changes
 *
 * - breaking: something changed ([#12](https://github.com/owner/repo/pull/12))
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

function groupOf(depth: number) {
	return Math.min(Math.max(depth, 1), 3);
}

function resolveLink(ctx: TegamiContext, entry: ChangelogEntry, repo: string): string {
	const file = relative(ctx.cwd, join(ctx.changelogDir, entry.filename));
	const result = spawnSync("git", ["log", "--diff-filter=A", "-1", "--format=%H%x00%s", "--", file], { cwd: ctx.cwd, encoding: "utf8" });
	if (result.status !== 0) return "";

	const [hash, subject = ""] = result.stdout.trim().split("\0");
	if (!hash) return "";

	// Squash-merged commits end with `(#123)`
	const pr = subject.match(/\(#(\d+)\)\s*$/)?.[1];
	if (pr) return ` ([#${pr}](https://github.com/${repo}/pull/${pr}))`;
	return ` ([${hash.slice(0, 7)}](https://github.com/${repo}/commit/${hash}))`;
}

function renderChanges(ctx: TegamiContext, entries: ChangelogEntry[], repo: string): string {
	const groups = new Map<number, { breaking: boolean; text: string }[]>();

	for (const entry of entries) {
		const link = resolveLink(ctx, entry, repo);

		for (const section of entry.sections) {
			const group = groupOf(section.depth);
			const content = section.content ? `\n\n${section.content.replace(/^(?=.)/gm, "  ")}` : "";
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
		const entries = groups.get(depth);
		if (!entries) continue;
		// List breaking changes first, keeping the original order otherwise
		const items = [...entries.filter((item) => item.breaking), ...entries.filter((item) => !item.breaking)].map((item) => item.text);
		// Separate bullets with a blank line when any of them has a body
		const separator = items.some((item) => item.includes("\n")) ? "\n\n" : "\n";
		lines.push(`### ${label}`, "", items.join(separator), "");
	}
	return lines.join("\n").trim();
}

function formatVersion(pkg: WorkspacePackage, distTag?: string) {
	const version = pkg.version ? `${pkg.name}@${pkg.version}` : pkg.name;
	return distTag && distTag !== "latest" ? `${version} (${distTag})` : version;
}

/** Generator for `CHANGELOG.md` files. */
export function changelogGenerator(repo: string): LogGenerator {
	return {
		generate({ pkg, packageDraft }) {
			const changes = renderChanges(this, packageDraft.changelogs ?? [], repo);
			return `## ${formatVersion(pkg, packageDraft.npm?.distTag)}\n\n${changes}`;
		},
	};
}

/** Release notes for the `github` plugin's `release.create` option. */
export function releaseNotes(repo: string) {
	return function (this: TegamiContext, { pkg, plan }: { pkg: WorkspacePackage; plan: PublishPlan }) {
		const changelogs = plan.packages.get(pkg.id)?.changelogs ?? [];
		if (changelogs.length === 0) return {};
		return { notes: renderChanges(this, changelogs, repo) };
	};
}
