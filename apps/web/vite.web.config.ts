import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite-plus";
import { resumeRenderer } from "./vite.nimi.config";

const root = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig(({ mode }) => {
	const config = resumeRenderer("web", {
		credentialMode: "same-origin-cookie",
		env: { ...loadEnv(mode, root, ""), ...process.env },
		release: mode === "web-release",
	});
	// A remote browser obtains workspace data through its PC connection.
	delete config.server?.proxy;
	return config;
});
