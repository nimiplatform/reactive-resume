import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { configureNimiElectronAppHostProfile } from "@nimiplatform/kit/shell/electron/host-profile";
import { app, BrowserWindow, ipcMain, Menu, net, protocol, session, shell, webContents } from "electron";
import { BrowserResume } from "./browser-resume.js";

declare const __NIMI_ELECTRON_PRODUCTION__: boolean;

// Bind user data, session data and temp to the Host profile Nimi Desktop
// prepared under the selected data root, before any session or window and
// before the rest of Kit loads: a module that failed to load first would
// leave Electron on its default paths in the OS user's profile.
try {
	configureNimiElectronAppHostProfile(app);
} catch (error) {
	process.stderr.write(`[nimi-app-host-profile] ${error instanceof Error ? error.message : String(error)}\n`);
	app.exit(78);
	throw error;
}

const {
	createNimiElectronAppChromeHost,
	isAllowedElectronRendererUrl,
	registerNimiElectronAppAssetProtocolScheme,
	registerNimiElectronAppBridge,
} = await import("@nimiplatform/kit/shell/electron/main");

const { startResumeWorkspace } = await import("./workspace.js");
const APP_ID = "io.github.nimiplatform.reactive-resume";
const NATIVE_BUNDLE_IDENTIFIER = "ai.nimi.apps.io.github.nimiplatform.reactive-resume";
const IS_PRODUCTION_BUNDLE = typeof __NIMI_ELECTRON_PRODUCTION__ !== "undefined" && __NIMI_ELECTRON_PRODUCTION__;
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(currentDir, "..");
const appIconPath = path.join(
	currentDir,
	process.platform === "win32" ? "app-icon.ico" : process.platform === "darwin" ? "app-icon-macos.png" : "app-icon.png",
);
if (IS_PRODUCTION_BUNDLE && !existsSync(appIconPath)) throw new Error("Packaged App icon is missing.");
const windowIcon = existsSync(appIconPath) ? appIconPath : undefined;
const preloadPath = path.join(currentDir, "preload.cjs");
const developmentRendererUrl = readDevelopmentRendererUrl();
let rendererUrl = developmentRendererUrl;
const allowedRendererUrls: string[] = [];
let resettingRenderer = false;
let quitting = false;

app.setName("Reactive Resume");
if (process.platform === "win32") {
	app.setAppUserModelId(IS_PRODUCTION_BUNDLE ? NATIVE_BUNDLE_IDENTIFIER : `ai.nimi.dev.apps.${APP_ID}`);
}
let chromeHost: ReturnType<typeof createNimiElectronAppChromeHost>;
registerNimiElectronAppAssetProtocolScheme(protocol);

void app.whenReady().then(async () => {
	if (process.platform === "darwin" && !IS_PRODUCTION_BUNDLE && windowIcon) app.dock?.setIcon(windowIcon);
	const workspaceController = new AbortController();
	const hostHeader = randomUUID();
	let databaseExit: Promise<void> | undefined;
	let workspace: Promise<(request: Request) => Promise<Response>> | undefined;
	const isBusinessPath = (pathname: string) => /^\/(api|uploads|cards|feedback)(?:\/|$)/.test(pathname);
	const backendServer = createServer(async (incoming, outgoing) => {
		try {
			const url = new URL(incoming.url || "/", rendererUrl);
			if (url.origin !== new URL(rendererUrl).origin) {
				outgoing.writeHead(400).end();
				return;
			}
			if (isBusinessPath(url.pathname)) {
				if (!workspace || incoming.headers["x-resume-host"] !== hostHeader) {
					outgoing.writeHead(403).end();
					return;
				}
				const headers = new Headers();
				for (const [name, values] of Object.entries(incoming.headers)) {
					if (name === "x-resume-host" || name === "host" || !values) continue;
					for (const value of Array.isArray(values) ? values : [values]) headers.append(name, value);
				}
				const cancelled = new AbortController();
				outgoing.on("close", () => {
					if (!outgoing.writableFinished) cancelled.abort();
				});
				const method = incoming.method || "GET";
				const options = {
					method,
					headers,
					signal: cancelled.signal,
					...(method !== "GET" && method !== "HEAD" ? { body: Readable.toWeb(incoming), duplex: "half" } : {}),
				};
				const response = await (await workspace)(new Request(url, options as RequestInit));
				response.headers.forEach((value, name) => {
					if (name !== "set-cookie") outgoing.setHeader(name, value);
				});
				const cookies = response.headers.getSetCookie();
				if (cookies.length) outgoing.setHeader("set-cookie", cookies);
				outgoing.writeHead(response.status);
				if (response.body) Readable.fromWeb(response.body as import("node:stream/web").ReadableStream).pipe(outgoing);
				else outgoing.end();
				return;
			}
			if (developmentRendererUrl || !["GET", "HEAD"].includes(incoming.method || "")) {
				outgoing.writeHead(404).end();
				return;
			}
			const root = path.join(appRoot, "dist");
			const asset = path.resolve(root, "." + decodeURIComponent(url.pathname));
			if (asset !== root && !asset.startsWith(root + path.sep)) {
				outgoing.writeHead(404).end();
				return;
			}
			const file = (await stat(asset).catch(() => null))?.isFile()
				? asset
				: incoming.headers.accept?.includes("text/html")
					? path.join(root, "index.html")
					: null;
			if (!file) {
				outgoing.writeHead(404).end();
				return;
			}
			const resource = await net.fetch(pathToFileURL(file).href);
			outgoing.setHeader("content-type", resource.headers.get("content-type") || "application/octet-stream");
			if (resource.body && incoming.method !== "HEAD")
				Readable.fromWeb(resource.body as import("node:stream/web").ReadableStream).pipe(outgoing);
			else outgoing.end();
		} catch (error) {
			if (!outgoing.headersSent) outgoing.writeHead(503);
			outgoing.end();
			console.error("[resume-request]", error instanceof Error ? error.name : "failed");
		}
	});
	const portFile = path.join(app.getPath("userData"), "resume-port");
	const port = developmentRendererUrl
		? Number(new URL(developmentRendererUrl).port) + 1
		: existsSync(portFile)
			? Number(await readFile(portFile, "utf8"))
			: 0;
	await new Promise<void>((resolve, reject) => {
		backendServer.once("error", reject);
		backendServer.listen(port, "127.0.0.1", resolve);
	});
	const address = backendServer.address();
	if (!address || typeof address === "string") throw new Error("No loopback workspace port.");
	if (!developmentRendererUrl) {
		if (!port) await writeFile(portFile, String(address.port), { flag: "wx" });
		rendererUrl = "http://127.0.0.1:" + address.port;
	}
	const site = new URL(rendererUrl);
	const browserResume = new BrowserResume(
		site.origin,
		async () => {
			if (!workspace) throw new Error("RESUME_UNAVAILABLE");
			return await workspace;
		},
		async () =>
			(await session.defaultSession.cookies.get({ url: site.origin }))
				.map((cookie) => cookie.name + "=" + cookie.value)
				.join("; "),
	);
	allowedRendererUrls.push(rendererUrl);
	chromeHost = createNimiElectronAppChromeHost({
		metadata: { name: "Reactive Resume", version: "6.1.2" },
		titleBarStyle: "native",
		allowedRendererUrls,
		app,
		appCommands: [{ id: "app.nimi-account", menu: "file", labels: { en: "Nimi account", zh: "Nimi 账号" } }],
		menu: {
			buildFromTemplate: (template) => Menu.buildFromTemplate(template as Electron.MenuItemConstructorOptions[]),
			setApplicationMenu: (menu) => Menu.setApplicationMenu(menu as Electron.Menu | null),
		},
	});

	session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [site.origin + "/*"] }, (details, done) => {
		const headers = { ...details.requestHeaders };
		for (const name of Object.keys(headers)) if (name.toLowerCase() === "x-resume-host") delete headers[name];
		if (
			isBusinessPath(new URL(details.url).pathname) &&
			details.frame &&
			!details.frame.parent &&
			isWorkspaceDocument(details.frame.url) &&
			BrowserWindow.getAllWindows().some((window) => window.webContents.id === details.webContentsId)
		) {
			headers["X-Resume-Host"] = hostHeader;
		}
		done({ requestHeaders: headers });
	});
	app.once("before-quit", () => backendServer.close());
	registerNimiElectronAppBridge({
		chromeHost,
		appId: APP_ID,
		allowedRendererUrls,
		assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },
		ipcMain,
		appCommandHandlers: {
			"resume.browser-requests": () => ({ requests: browserResume.listRequests(), error: browserResume.error }),
			"resume.browser-open": (input) => browserResume.open(input.payload.resumeId, input.payload.check),
			"resume.browser-close": () => {
				browserResume.close();
				return { closed: true };
			},
			"resume.workspace": async () => {
				if (!workspace) return { ready: false, message: "The Nimi workspace session has not started." };
				try {
					await workspace;
					return { ready: true };
				} catch (error) {
					const code = (error as NodeJS.ErrnoException)?.code;
					const help =
						"Could not open the local resume workspace. Check that its database and upload folder are available.";
					return {
						ready: false,
						message: typeof code === "string" && /^[A-Z0-9_]{1,48}$/.test(code) ? help + " (" + code + ")" : help,
					};
				}
			},
		},
		onSessionReady: (services) => {
			workspace = startResumeWorkspace({
				services,
				signal: workspaceController.signal,
				origin: site.origin,
				onDatabaseExit: (exit) => {
					databaseExit = exit;
				},
				storageRoot: path.join(app.getPath("appData"), "Reactive Resume"),
				businessRoot: app.isPackaged ? path.join(process.resourcesPath, "resume") : appRoot,
				databaseScript: app.isPackaged
					? path.join(process.resourcesPath, "resume", "apps", "server", "postgres.mjs")
					: path.join(appRoot, "src-electron", "postgres.mjs"),
			});
			void browserResume.serve(services.integration, workspaceController.signal).catch((cause: unknown) => {
				browserResume.error = cause instanceof Error ? cause.message : "RESUME_PROVIDER_UNAVAILABLE";
				if (!workspaceController.signal.aborted) console.error("[resume-browser] Document provider unavailable");
			});
			void workspace.catch((error) =>
				console.error("[resume-startup]", error instanceof Error ? error.name : "workspace unavailable"),
			);
		},
		onSessionInvalidated: () => {
			browserResume.close();
			if (workspace) {
				workspaceController.abort();
				app.quit();
			} else {
				resetAccountScopedRenderer();
			}
		},
	});
	app.once("before-quit", (event) => {
		workspaceController.abort();
		if (databaseExit) {
			event.preventDefault();
			void databaseExit.then(() => app.quit());
		}
	});
	await createMainWindow();
	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
	});
});

app.on("window-all-closed", () => {
	if (process.platform !== "darwin" && !resettingRenderer && BrowserWindow.getAllWindows().length === 0) app.quit();
});
app.on("before-quit", () => {
	quitting = true;
});

// A revoked/account-changed scope must not leave renderer timers or queued
// promises alive to use the rebound Host. This does not run on normal renewal.
function resetAccountScopedRenderer(): void {
	const windows = BrowserWindow.getAllWindows();
	if (quitting || windows.length === 0) return;
	resettingRenderer = true;
	try {
		for (const window of windows) window.destroy();
		void createMainWindow().catch((error: unknown) => {
			process.stderr.write(`[nimi-app-session-reset] ${error instanceof Error ? error.message : String(error)}\n`);
		});
	} finally {
		resettingRenderer = false;
	}
}

function isWorkspaceDocument(url: string) {
	return isAllowedElectronRendererUrl(url, allowedRendererUrls) && new URL(url).pathname === "/";
}

async function createMainWindow(): Promise<void> {
	const window = new BrowserWindow({
		width: 1180,
		height: 780,
		minWidth: 360,
		minHeight: 560,
		title: "Reactive Resume",
		icon: windowIcon,
		autoHideMenuBar: true,
		webPreferences: {
			preload: preloadPath,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});
	chromeHost.bindWindow(window);
	window.webContents.setWindowOpenHandler(({ url }) => {
		if (isWorkspaceDocument(window.webContents.getURL())) {
			const destination = new URL(url);
			if (destination.protocol === "https:" && !destination.username && !destination.password)
				void shell.openExternal(destination.href);
		}
		return { action: "deny" };
	});
	window.webContents.on("will-navigate", (event, url) => {
		if (!isWorkspaceDocument(url)) event.preventDefault();
	});
	window.webContents.on("will-redirect", (event, url) => {
		if (!isWorkspaceDocument(url)) event.preventDefault();
	});
	try {
		await window.loadURL(rendererUrl);
	} catch (error) {
		if (!window.isDestroyed()) throw error;
	}
}

function readDevelopmentRendererUrl(): string {
	const flag = "--nimi-dev-renderer-url";
	const prefix = "--nimi-dev-renderer-url=";
	const hasDevelopmentRendererArgument = process.argv.some((value) => value === flag || value.startsWith(prefix));
	if (IS_PRODUCTION_BUNDLE && hasDevelopmentRendererArgument) {
		throw new Error("The production Electron bundle rejects --nimi-dev-renderer-url.");
	}
	if (process.argv.includes(flag)) throw new Error("Nimi development renderer URL is missing.");
	const values = process.argv.filter((value) => value.startsWith(prefix));
	if (values.length === 0) return "";
	if (values.length !== 1) throw new Error("Nimi development renderer URL must be singular.");
	const selected = values[0];
	if (!selected) throw new Error("Nimi development renderer URL is missing.");
	const raw = selected.slice(prefix.length);
	const parsed = new URL(raw);
	if (
		parsed.protocol !== "http:" ||
		!["127.0.0.1", "localhost", "[::1]", "::1"].includes(parsed.hostname.toLowerCase()) ||
		!parsed.port ||
		parsed.username ||
		parsed.password ||
		(parsed.pathname !== "/" && parsed.pathname !== "") ||
		parsed.search ||
		parsed.hash
	) {
		throw new Error("Nimi development renderer URL must be exact loopback.");
	}
	return parsed.origin;
}
