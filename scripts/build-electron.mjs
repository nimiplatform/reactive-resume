import { writeFile } from "node:fs/promises";
import { build } from "esbuild";
import "./bundle-electron-preload.mjs";

await build({
	entryPoints: ["src-electron/main.ts"],
	outfile: "dist-electron/main.js",
	platform: "node",
	format: "esm",
	packages: "external",
	bundle: true,
});

await writeFile("dist-electron/package.json", JSON.stringify({ type: "module" }));
