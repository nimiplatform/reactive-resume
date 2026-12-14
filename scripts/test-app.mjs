import { execFileSync, fork, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { globSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// The PDF export tests use Poppler to check both text and page geometry.
function hasPoppler() {
	const result = spawnSync("pdftotext", ["-v"], { encoding: "utf8" });
	return result.status === 0 && /poppler/i.test(result.stderr + result.stdout);
}

if (process.env.GITHUB_ACTIONS === "true" && !hasPoppler()) {
	if (process.platform === "win32") {
		execFileSync("choco", ["install", "poppler", "--version=26.9.0", "--yes", "--no-progress"], { stdio: "inherit" });
		// GitHub Windows images also ship Xpdf's pdftotext, which lacks Poppler's -bbox.
		const tools = path.join(process.env.ChocolateyInstall, "lib", "poppler", "tools");
		const [binary] = globSync("**/pdftotext.exe", { cwd: tools });
		if (!binary) throw new Error("Poppler installation did not contain pdftotext.exe");
		process.env.PATH = path.join(tools, path.dirname(binary)) + path.delimiter + process.env.PATH;
	} else if (process.platform === "darwin") {
		execFileSync("brew", ["install", "poppler"], { stdio: "inherit" });
	}
	if (!hasPoppler()) throw new Error("PDF export tests require Poppler's pdftotext");
}

function runSuite(adminUrl) {
	const tests = process.argv.slice(2);
	const child = spawn(
		process.execPath,
		["tooling/dev/test-db.mjs", "exec", "--", "pnpm", ...(tests.length ? tests : ["test"])],
		{
			cwd: root,
			stdio: "inherit",
			windowsHide: true,
			env: { ...process.env, ...(adminUrl ? { TEST_DB_ADMIN_URL: adminUrl } : {}) },
		},
	);
	return new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code) => resolve(code ?? 1));
	});
}

if (process.env.TEST_DB_ADMIN_URL || !["win32", "darwin"].includes(process.platform)) {
	process.exitCode = await runSuite(process.env.TEST_DB_ADMIN_URL);
} else {
	const directory = await mkdtemp(path.join(tmpdir(), "reactive-resume-tests-"));
	const password = randomBytes(32).toString("hex");
	const passwordFile = path.join(directory, "password");
	await writeFile(passwordFile, password, { mode: 0o600 });
	const env = { LANG: "C", LC_ALL: "C", PGCLIENTENCODING: "UTF8" };
	for (const name of [
		"SystemRoot",
		"WINDIR",
		"PATH",
		"TEMP",
		"TMP",
		"TMPDIR",
		"HOME",
		"USERPROFILE",
		"APPDATA",
		"LOCALAPPDATA",
		"COMSPEC",
	]) {
		if (process.env[name]) env[name] = process.env[name];
	}
	const db = fork(path.join(root, "src-electron/postgres.mjs"), [], {
		env,
		stdio: ["ignore", "ignore", "inherit", "ipc"],
		windowsHide: true,
	});
	const stopped = new Promise((resolve) => db.once("exit", resolve));
	try {
		const ready = new Promise((resolve, reject) => {
			db.once("error", reject);
			db.once("exit", () => reject(new Error("The isolated test database stopped during startup.")));
			db.once("message", (result) => (result.error ? reject(new Error(result.error)) : resolve(result.port)));
		});
		db.send({ directory: path.join(directory, "cluster"), passwordFile });
		const port = await ready;
		process.exitCode = await runSuite(`postgresql://resume:${password}@127.0.0.1:${port}/postgres`);
	} finally {
		if (db.connected) db.disconnect();
		await stopped;
		await rm(directory, { recursive: true, force: true });
	}
}
