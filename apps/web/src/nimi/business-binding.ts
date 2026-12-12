import type { NimiShellElement } from "@nimiplatform/app-shell";

export const documentGrantKey = "reactive-resume.selected-document.v1";
const bindingKey = "reactive-resume.business-context.v1";
type Binding = { owner?: string; targetRef?: string };
let binding: Binding = JSON.parse(sessionStorage.getItem(bindingKey) ?? "null") ?? {};

function persist() {
	sessionStorage.setItem(bindingKey, JSON.stringify(binding));
}

export function bindDocumentTarget(targetRef: string) {
	binding.targetRef = targetRef;
}

export function documentTarget() {
	return binding.targetRef;
}

export function bindDocumentOwner(owner: string) {
	if (binding.owner && binding.owner !== owner) {
		clearBusinessBinding();
		throw new Error("RESUME_ACCESS_ENDED");
	}
	binding.owner = owner;
	persist();
}

export function clearBusinessBinding() {
	sessionStorage.removeItem(documentGrantKey);
	binding = {};
	persist();
}

export function observeShellSignOut(shell: NimiShellElement) {
	let ending = false;
	const onStateChange = () => {
		const state = shell.snapshot;
		const signOut = state.busy === "sign-out" || state.pendingRevocation || state.identity.status === "signed-out";
		if (signOut && !ending) {
			ending = true;
			clearBusinessBinding();
		}
		if (!signOut) ending = false;
	};
	const onRevoked = () => {
		ending = true;
		clearBusinessBinding();
	};
	shell.addEventListener("nimi:state-change", onStateChange);
	shell.addEventListener("nimi:revoked", onRevoked);
	return () => {
		shell.removeEventListener("nimi:state-change", onStateChange);
		shell.removeEventListener("nimi:revoked", onRevoked);
	};
}
