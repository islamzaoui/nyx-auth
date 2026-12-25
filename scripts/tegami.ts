import type { TegamiContext } from "tegami";
import { tegami } from "tegami";
import { runCli } from "tegami/cli";
import { github } from "tegami/plugins/github";

import { changelogGenerator, formatVersion, releaseNotes, releasePrBody } from "./changelog.ts";

const repo = "islamzaoui/nyx-auth";

/** Package id -> version before the release bumps it. */
const previousVersions = new Map<string, string | undefined>();

const findReleased = (context: TegamiContext) =>
	context.graph.getPackages().filter((pkg) => previousVersions.has(pkg.id) && pkg.version !== previousVersions.get(pkg.id));

/** `chore: release @nyx-auth/core@1.2.3, ...`, read from the already-bumped versions. */
const releaseTitle = (context: TegamiContext) => `chore: release ${findReleased(context).map(formatVersion).join(", ")}`;

const paper = tegami({
	generator: changelogGenerator(repo),
	plugins: [
		{
			name: "previous-versions",
			initCliDraft() {
				for (const pkg of this.graph.getPackages()) previousVersions.set(pkg.id, pkg.version);
			},
		},
		github({
			repo,
			release: {
				create: releaseNotes(repo),
			},
			versionPr: {
				base: "main",
				create({ draft }) {
					return { title: releaseTitle(this), body: releasePrBody(this, findReleased(this), draft, repo) };
				},
				commit({ type }) {
					if (type === "version-packages") return { title: releaseTitle(this) };
					return undefined;
				},
			},
		}),
	],
	npm: {
		client: "bun",
		onBreakPeerDep: "ignore",
		trustedPublish: {
			provider: "github",
			workflow: "publish.yaml",
		},
	},
	packages: {
		"@nyx-auth/core": {},
		"@nyx-auth/drizzle-adapter": {},
	},
});

await runCli(paper);
