import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { parse, stringify } from "yaml";

/** Install the server's locked runtime packages in a relocatable, hoisted directory.
 * The server build already bundles the Reactive Resume workspace packages. */
export async function stageResumeServer(appRoot, stagingRoot) {
	const businessRoot = path.join(stagingRoot, "resume");
	const server = path.join(businessRoot, "apps", "server");
	const install = path.join(stagingRoot, "server-dependencies");
	const read = (file) => readFile(path.join(appRoot, file), "utf8");
	const rootPackage = JSON.parse(await read("package.json"));
	const source = JSON.parse(await read("apps/server/package.json"));
	const workspace = parse(await read("pnpm-workspace.yaml"));
	const lock = parse(await read("pnpm-lock.yaml"));
	const importer = lock.importers["apps/server"];
	const runtime = {
		name: "reactive-resume-server",
		version: rootPackage.version,
		private: true,
		type: "module",
		packageManager: rootPackage.packageManager,
	};
	// These packages locate native code, workers or font data at runtime. Everything
	// else is compiled into the PC business server, including the original routers.
	const physical = new Set([
		"sharp",
		"pdfjs-dist",
		"@formepdf/core",
		"harfbuzzjs",
		"@resvg/resvg-wasm",
		"@embedded-postgres/windows-x64",
		"@embedded-postgres/darwin-arm64",
	]);
	await mkdir(path.join(server, "dist"), { recursive: true });
	await build({
		entryPoints: [path.join(appRoot, "apps/server/dist/nimi.mjs")],
		outfile: path.join(server, "dist/nimi.mjs"),
		platform: "node",
		target: "node24",
		bundle: true,
		format: "esm",
		external: [...physical, "pg-native"],
		banner: {
			js: 'import { createRequire as createResumeRequire } from "node:module";const require = createResumeRequire(import.meta.url);',
		},
	});
	const selected = {};
	for (const section of ["dependencies", "optionalDependencies"]) {
		runtime[section] = {};
		selected[section] = {};
		for (const [name, declaration] of Object.entries(source[section] ?? {})) {
			if (!physical.has(name)) continue;
			runtime[section][name] = declaration;
			const locked = importer[section][name];
			const override = workspace.overrides?.[name];
			selected[section][name] = override?.startsWith("file:") ? { ...locked, specifier: override } : locked;
		}
	}
	lock.importers = { ".": selected };
	workspace.packages = [];
	workspace.nodeLinker = "hoisted";
	workspace.allowUnusedPatches = true;
	await mkdir(install, { recursive: true });
	await mkdir(server, { recursive: true });
	await writeFile(path.join(install, "package.json"), JSON.stringify(runtime));
	await writeFile(path.join(install, "pnpm-workspace.yaml"), stringify(workspace));
	await writeFile(path.join(install, "pnpm-lock.yaml"), stringify(lock, { lineWidth: 0 }));
	for (const spec of Object.values(workspace.overrides ?? {})) {
		if (!spec.startsWith("file:")) continue;
		const local = spec.slice(5);
		const dest = path.join(install, local);
		await mkdir(path.dirname(dest), { recursive: true });
		await cp(path.join(appRoot, local), dest);
	}
	for (const local of Object.values(workspace.patchedDependencies ?? {})) {
		await mkdir(path.dirname(path.join(install, local)), { recursive: true });
		await cp(path.join(appRoot, local), path.join(install, local));
	}
	const pnpm = process.env.npm_execpath;
	if (!pnpm) throw new Error("Run the Electron build with pnpm.");
	const pnpmArgs = ["install", "--frozen-lockfile", "--prod"];
	const isJsEntry = /\.[cm]?js$/i.test(pnpm);
	const isCmdEntry = /\.(?:cmd|bat)$/i.test(pnpm);
	execFileSync(
		isJsEntry ? process.execPath : isCmdEntry ? process.env.ComSpec || "cmd.exe" : pnpm,
		isJsEntry ? [pnpm, ...pnpmArgs] : isCmdEntry ? ["/d", "/s", "/c", pnpm, ...pnpmArgs] : pnpmArgs,
		{
			cwd: install,
			stdio: "inherit",
			windowsHide: true,
		},
	);
	const dependencies = path.join(install, "node_modules");
	// On POSIX, pnpm install links package CLIs into node_modules/**/.bin, which macOS codesign rejects inside Resources.
	const binDirs = [];
	for (const entry of await readdir(dependencies, { recursive: true, withFileTypes: true })) {
		if (entry.isDirectory() && entry.name === ".bin") {
			binDirs.push(path.join(entry.parentPath, entry.name));
		}
	}
	await Promise.all(binDirs.map((dir) => rm(dir, { recursive: true, force: true })));
	await rename(dependencies, path.join(server, "node_modules"));
	for (const folder of ["prompts", "wasm"]) {
		await cp(path.join(appRoot, "apps/server/dist", folder), path.join(server, "dist", folder), { recursive: true });
	}
	await cp(path.join(appRoot, "src-electron/postgres.mjs"), path.join(server, "postgres.mjs"));
	await cp(path.join(appRoot, "migrations"), path.join(businessRoot, "migrations"), { recursive: true });
	return businessRoot;
}
