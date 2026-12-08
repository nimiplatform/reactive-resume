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
	script.textContent = JSON.stringify(__NIMI_APP_SHELL_BOOTSTRAP__);
	(document.head ?? document.documentElement).appendChild(script);
}

const shell = ensureNimiShellMounted(document);
const unlistenMenu = listenShell("nimi.chrome.command", (event) => {
	const payload = event.payload as { commandId?: string } | undefined;
	if (payload?.commandId === "app.nimi-account" && shell?.session?.account.kind === "home-managed") {
		void shell.session.account.openAccountOwner();
	}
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
