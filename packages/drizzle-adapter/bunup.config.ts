import { defineConfig } from "bunup";

export default defineConfig({
	entry: ["src/sqlite.ts", "src/postgres.ts", "src/mysql.ts"],
	sourceBase: "src",
	format: "esm",
	target: "browser",
	dts: true,
	sourcemap: "linked",
	exports: true,
});
