import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite-plus";
import { resumeRenderer } from "./vite.nimi.config";

const root = fileURLToPath(new URL("../..", import.meta.url));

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
	// A remote browser obtains workspace data through its PC connection.
	delete config.server?.proxy;
	return config;
});
