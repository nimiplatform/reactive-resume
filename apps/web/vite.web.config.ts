import { cpSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite-plus";
import { resumeRenderer } from "./vite.nimi.config";

const root = fileURLToPath(new URL("../..", import.meta.url));
const assets = fileURLToPath(new URL("./public", import.meta.url));

export default defineConfig(({ mode }) => {
	const env = { ...loadEnv(mode, root, ""), ...process.env };
	// pnpm runs Vite in apps/web, while the release workflow collects the archive at the repository root.
	if (mode === "web-release" && env.NIMI_WEB_ARCHIVE) {
		env.NIMI_WEB_ARCHIVE = path.resolve(root, env.NIMI_WEB_ARCHIVE);
	}
	const config = resumeRenderer("web", {
		credentialMode: "same-origin-cookie",
		env,
		release: mode === "web-release",
	});
	if (mode === "web-release") {
		// Offer the downloadable extension ZIP without serving its unpacked scripts from the App origin.
		config.build = { ...config.build, copyPublicDir: false };
		config.plugins?.push({
			name: "resume-hosted-public-assets",
			writeBundle: {
				order: "pre",
				sequential: true,
				handler({ dir }) {
					if (!dir) throw new Error("Missing hosted Web output directory.");
					cpSync(assets, dir, {
						recursive: true,
						filter: (source) => source !== path.join(assets, "capture-helper"),
					});
				},
			},
		});
	}
	// A remote browser obtains workspace data through its PC connection.
	delete config.server?.proxy;
	return config;
});
