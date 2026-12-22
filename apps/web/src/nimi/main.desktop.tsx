import { ensureNimiShellMounted, invokeShell, listenShell } from "@nimiplatform/app-shell/runtime";
import { mountResume } from "./mount";

if (
	typeof document !== "undefined" &&
	!document.getElementById("nimi-shell-bootstrap") &&
	typeof __NIMI_APP_SHELL_BOOTSTRAP__ !== "undefined"
) {
	const script = document.createElement("script");
	script.id = "nimi-shell-bootstrap";
	script.type = "application/json";
	script.textContent = JSON.stringify({ ...__NIMI_APP_SHELL_BOOTSTRAP__, accessMode: "auth-required" });
	(document.head ?? document.documentElement).appendChild(script);
}

const shell = ensureNimiShellMounted(document);
shell?.setAttribute("access-mode", "auth-required");
const unlistenMenu = listenShell("nimi.chrome.command", (event) => {
	const payload = event.payload as { commandId?: string } | undefined;
	if (payload?.commandId === "app.nimi-account") shell?.openCenter({ section: "account" });
}).catch(() => () => {});

const dispose = mountResume({
	carrier: "desktop",
	invokeDesktopCommand: invokeShell,
});

if (import.meta.hot) {
	import.meta.hot.dispose(() => {
		void unlistenMenu.then((off) => off());
		dispose();
	});
}
