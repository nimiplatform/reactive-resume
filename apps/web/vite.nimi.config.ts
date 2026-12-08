import path from "node:path";
import { fileURLToPath } from "node:url";
import { nimiAppVitePlugin } from "@nimiplatform/app-tools/vite";
import { defineConfig, mergeConfig, type ViteBuilder } from "vite-plus";
import base from "./vite.config";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export function resumeRenderer(entry: "desktop" | "web", nimiPluginOptions?: Parameters<typeof nimiAppVitePlugin>[0]) {
	const outDir = path.resolve(repoRoot, entry === "desktop" ? "dist/renderer" : "dist-web");
	const config = mergeConfig(base, {
		...(entry === "desktop" ? { base: "/" } : {}),
		define: { __NIMI_RESUME__: "true" },
		builder: {
			buildApp: async (builder: ViteBuilder) => {
				const client = builder.environments.client;
				if (!client) throw new Error("Missing the resume client build.");
				await builder.build(client);
			},
		},
		plugins: [
			nimiAppVitePlugin({
				root: repoRoot,
				...nimiPluginOptions,
			}),
			{
				name: "reactive-resume-nimi-entry",
				transformIndexHtml: {
					order: "pre",
					handler: (html: string) => html.replace('src="/src/main.tsx"', `src="/src/nimi/main.${entry}.tsx"`),
				},
			},
		],
		resolve: { dedupe: ["react", "react-dom", "react/jsx-runtime"] },
		build: { emptyOutDir: true, outDir },
	});
	if (config.server) {
		delete config.server.proxy;
		if (entry === "desktop")
			config.server.proxy = Object.fromEntries(
				["/api", "/uploads", "/cards", "/feedback"].map((prefix) => [prefix, { target: "http://127.0.0.1:6094" }]),
			);
	}
	return config;
}

export default defineConfig(resumeRenderer("desktop"));
