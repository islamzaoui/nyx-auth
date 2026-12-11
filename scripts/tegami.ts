import { tegami } from "tegami";
import { runCli } from "tegami/cli";
import { github } from "tegami/plugins/github";
import { changelogGenerator, releaseNotes } from "./changelog";

const repo = "islamzaoui/nyx-auth";

const paper = tegami({
	generator: changelogGenerator(repo),
	plugins: [
		github({
			repo,
			release: {
				create: releaseNotes(repo),
			},
			versionPr: {
				base: "main",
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
