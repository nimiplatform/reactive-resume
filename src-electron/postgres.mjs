import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

const binaries =
	process.platform === "win32" && process.arch === "x64"
		? await import("@embedded-postgres/windows-x64")
		: process.platform === "darwin" && process.arch === "arm64"
			? await import("@embedded-postgres/darwin-arm64")
			: null;
if (!binaries) throw new Error("Unsupported PostgreSQL target.");

function run(program, args) {
	return new Promise((resolve, reject) => {
		const child = spawn(program, args, {
			stdio: ["ignore", "ignore", args.includes("start") ? "ignore" : "pipe"],
			windowsHide: true,
		});
		let message = "";
		child.stderr?.setEncoding("utf8").on("data", (data) => {
			message = (message + data).slice(-1200);
		});
		child.once("error", reject);
		child.once("exit", (code) =>
			code === 0 ? resolve() : reject(new Error(message || `PostgreSQL exited with code ${code}`)),
		);
	});
}

let startup;
let activeDirectory;
let closing = false;
process.once("disconnect", async () => {
	closing = true;
	await startup?.catch(() => {});
	if (activeDirectory) await run(binaries.pg_ctl, ["-D", activeDirectory, "-w", "-m", "fast", "stop"]);
});
process.once("message", ({ directory, passwordFile }) => {
	startup = (async () => {
		if (!existsSync(path.join(directory, "PG_VERSION"))) {
			await run(binaries.initdb, [
				"-D",
				directory,
				"-U",
				"resume",
				"--auth=scram-sha-256",
				"--pwfile=" + passwordFile,
				"--encoding=UTF8",
				"--locale=C",
			]);
		}
		if (closing) return;
		const socket = createServer();
		await new Promise((resolve, reject) => {
			socket.once("error", reject);
			socket.listen(0, "127.0.0.1", resolve);
		});
		const { port } = socket.address();
		await new Promise((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())));
		await run(binaries.pg_ctl, [
			"-D",
			directory,
			"-w",
			"-l",
			path.join(path.dirname(directory), "postgres.log"),
			"-o",
			`-h 127.0.0.1 -p ${port}`,
			"start",
		]);
		activeDirectory = directory;
		if (process.connected) process.send({ port });
	})();
	void startup.catch((error) => {
		if (process.connected) process.send({ error: error.message });
		if (process.connected) process.disconnect();
		process.exitCode = 1;
	});
});
