import { defineConfig, mergeConfig, type ViteBuilder } from "vite-plus";
import base from "./vite.config";

export function resumeRenderer(entry: "desktop" | "web") {
	const config = mergeConfig(base, {
		define: { __NIMI_RESUME__: "true" },
		builder: {
			buildApp: async (builder: ViteBuilder) => {
				const client = builder.environments.client;
				if (!client) throw new Error("Missing the resume client build.");
				await builder.build(client);
			},
		},
		plugins: [
			{
				name: "reactive-resume-nimi-entry",
				transformIndexHtml: {
					order: "pre",
					handler: (html: string) => html.replace('src="/src/main.tsx"', `src="/src/nimi/main.${entry}.tsx"`),
				},
			},
		],
		resolve: { dedupe: ["react", "react-dom", "react/jsx-runtime"] },
		build: { emptyOutDir: true, outDir: entry === "desktop" ? "../../dist/renderer" : "../../dist-web" },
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
