import {
	ensureNimiShellMounted,
	invokeShell,
	listenShell,
	type NimiShellBootstrap,
} from "@nimiplatform/app-shell/runtime";
import { mountResume } from "./mount";

const DESKTOP_SHELL_BOOTSTRAP: NimiShellBootstrap = {
	appId: "io.github.nimiplatform.reactive-resume",
	slug: "reactive-resume",
	displayName: "Reactive Resume",
	description: "Build a resume, tailor a cover letter, prepare for interviews and share a reviewed application.",
	surfaceTone: "auto",
	accessMode: "auth-required",
	carrier: "native",
	aiSlots: [
		{
			slotId: "main",
			capabilityContract: "text.generate",
			label: "Writing & Assistant",
			description: "Primary text model for resume editing, cover letters, and career assistant suggestions.",
			required: true,
		},
		{
			slotId: "transcribe",
			capabilityContract: "audio.transcribe",
			label: "Speech Transcription",
			description: "Optional model for transcribing spoken answers in interview practice.",
			required: false,
		},
		{
			slotId: "speech",
			capabilityContract: "audio.synthesize",
			label: "Read-Aloud Speech",
			description: "Optional speech model and voice for reading interview practice questions aloud.",
			required: false,
		},
	],
};

if (typeof document !== "undefined" && !document.getElementById("nimi-shell-bootstrap")) {
	const script = document.createElement("script");
	script.id = "nimi-shell-bootstrap";
	script.type = "application/json";
	script.textContent = JSON.stringify(DESKTOP_SHELL_BOOTSTRAP);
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
