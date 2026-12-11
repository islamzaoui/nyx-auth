import { defineConfig } from "bunup";

export default defineConfig({
	entry: ["src/index.ts", "src/adapter.ts", "src/core.ts", "src/errors.ts", "src/time-span.ts"],
	sourceBase: "src",
	format: "esm",
	target: "browser",
	dts: true,
	splitting: true,
	exports: true,
});
