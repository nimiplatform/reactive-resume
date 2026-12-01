import { fileURLToPath } from "node:url";
import { nimiWebViteConfig } from "@nimiplatform/app-tools/web";
import { defineConfig, loadEnv, mergeConfig } from "vite-plus";
import { resumeRenderer } from "./vite.nimi.config";

const root = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig(({ command, mode }) => {
	const config = resumeRenderer("web");
	// A remote browser obtains workspace data through its PC connection.
	delete config.server?.proxy;
	return mergeConfig(
		config,
		nimiWebViteConfig({
			credentialMode: "same-origin-cookie",
			root,
			env: { ...loadEnv(mode, root, ""), ...process.env },
			serve: command === "serve",
			release: mode === "web-release",
		}),
	);
});
