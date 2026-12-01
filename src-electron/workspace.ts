import type { NimiElectronAppBusinessServices } from "@nimiplatform/kit/shell/electron/main";
import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { asNimiError } from "@nimiplatform/sdk";

async function workspaceDirectory(services: NimiElectronAppBusinessServices, root: string, signal: AbortSignal) {
	const record = "resume/workspace.json";
	const doc = await services.storage.readJson(record).catch((error) => {
		if (["NOT_FOUND", "not-found"].includes(asNimiError(error).reasonCode)) return { value: null };
		throw error;
	});
	signal.throwIfAborted();
	let id = doc.value;
	if (id === null) {
		id = randomUUID();
		await services.storage.writeJson(record, id);
	}
	if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) {
		throw new Error("The saved resume workspace identifier is invalid.");
	}
	const directory = path.join(root, id);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	return directory;
}

async function workspaceSecret(directory: string, file: string) {
	const target = path.join(directory, file);
	try {
		return await readFile(target, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const value = randomBytes(32).toString("hex");
	await writeFile(target, value, { flag: "wx", mode: 0o600 });
	return value;
}

export async function startResumeWorkspace(options: {
	services: NimiElectronAppBusinessServices;
	storageRoot: string;
	businessRoot: string;
	databaseScript: string;
	origin: string;
	signal: AbortSignal;
	onDatabaseExit: (exit: Promise<void>) => void;
}) {
	const { services, signal, origin } = options;
	const directory = await workspaceDirectory(services, options.storageRoot, signal);
	const password = await workspaceSecret(directory, "database-password");
	const authSecret = await workspaceSecret(directory, "account-secret");
	signal.throwIfAborted();
	// PostgreSQL is a separate business process. Pass only its operating system environment.
	const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: "1", LANG: "C", PGCLIENTENCODING: "UTF8", LC_ALL: "C" };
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
	const child = fork(options.databaseScript, [], {
		env,
		stdio: ["ignore", "ignore", "pipe", "ipc"],
		windowsHide: true,
	});
	options.onDatabaseExit(new Promise((resolve) => child.once("exit", () => resolve())));
	child.stderr?.pipe(process.stderr);
	const stop = () => {
		if (child.connected) child.disconnect();
	};
	let stopBusiness: (() => Promise<void>) | undefined;
	signal.addEventListener(
		"abort",
		() => {
			if (stopBusiness) void stopBusiness().then(stop, stop);
			else stop();
		},
		{ once: true },
	);
	try {
		const port = await new Promise<number>((resolve, reject) => {
			child.once("error", reject);
			child.once("exit", () => reject(new Error("The resume database stopped during startup.")));
			child.once("message", (msg: { port?: number; error?: string }) => {
				if (msg.error) return reject(new Error(msg.error));
				if (!Number.isInteger(msg.port) || !msg.port || msg.port < 1 || msg.port > 65535)
					return reject(new Error("Invalid database port."));
				resolve(msg.port);
			});
			child.send({
				directory: path.join(directory, "postgres"),
				passwordFile: path.join(directory, "database-password"),
			});
		});
		signal.throwIfAborted();
		const uploads = path.join(directory, "uploads");
		Object.assign(process.env, {
			APP_URL: origin,
			AUTH_SECRET: authSecret,
			DATABASE_URL: `postgresql://resume:${password}@127.0.0.1:${port}/postgres`,
			STORAGE_BACKEND: "local",
			LOCAL_STORAGE_PATH: uploads,
			DEPLOYMENT_NAMESPACE: "nimi",
		});
		await mkdir(uploads, { recursive: true, mode: 0o700 });
		const backend = await import(pathToFileURL(path.join(options.businessRoot, "apps/server/dist/nimi.mjs")).href);
		signal.throwIfAborted();
		const business = await backend.openResumeWorkspace(services, signal);
		stopBusiness = business.stop;
		if (signal.aborted) {
			await business.stop();
			signal.throwIfAborted();
		}
		return business.fetch as (request: Request) => Promise<Response>;
	} catch (error) {
		stop();
		throw error;
	}
}
