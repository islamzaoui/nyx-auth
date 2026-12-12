import { defineConfig } from "bunup";

export default defineConfig({
	entry: ["src/index.ts", "src/adapter.ts"],
	sourceBase: "src",
	format: "esm",
	target: "browser",
	dts: true,
	splitting: true,
	exports: true,
});
