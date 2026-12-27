import { defineConfig } from "bunup";

export default defineConfig({
	entry: ["src/index.ts", "src/plugins/index.ts"],
	sourceBase: "src",
	format: "esm",
	target: "browser",
	dts: true,
	sourcemap: "linked",
	exports: true,
});
