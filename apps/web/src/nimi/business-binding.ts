import type { NimiAppScope, NimiAppSessionSnapshot, NimiShellElement, NimiShellEvents } from "@nimiplatform/app-shell";

export const NIMI_REVOCATION_REASON_CODES = new Set([
	"RUNTIME_CLIENT_SOURCE_PAUSED",
	"RUNTIME_CLIENT_NOT_ADMITTED",
	"SOURCE_NOT_ALLOWED",
	"RUNTIME_CLIENT_CONTEXT_INVALID",
	"PRIMARY_RUNTIME_BINDING_CHANGED",
	"RUNTIME_CLIENT_SOURCE_CHANGED",
]);

export function isRevokedSnapshot(snapshot: NimiAppSessionSnapshot | null): boolean {
	if (!snapshot) return false;
	return Boolean(snapshot.pendingRevocation) || NIMI_REVOCATION_REASON_CODES.has(snapshot.issue?.reasonCode ?? "");
}

export function resolveSnapshotScope(snapshot: NimiAppSessionSnapshot | null): NimiAppScope | null {
	if (!snapshot) return null;
	if (snapshot.runtime.status === "connected") return snapshot.runtime.scope;
	return snapshot.webView?.scope ?? null;
}

export function resolveStableViewKey(
	detailViewKey: string | null | undefined,
	snapshot: NimiAppSessionSnapshot | null,
	scope: NimiAppScope | null,
): string | null {
	return detailViewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null;
}

export const documentGrantKey = "reactive-resume.selected-document.v1";
const bindingKey = "reactive-resume.business-context.v1";
type Binding = { owner?: string; targetRef?: string; viewKey?: string };
let binding: Binding = JSON.parse(sessionStorage.getItem(bindingKey) ?? "null") ?? {};

function persist() {
	sessionStorage.setItem(bindingKey, JSON.stringify(binding));
}

export function hasBusinessBinding(): boolean {
	return Boolean(binding.owner || binding.targetRef || binding.viewKey || sessionStorage.getItem(documentGrantKey));
}

export function bindDocumentTarget(targetRef: string, viewKey?: string | null) {
	if (binding.viewKey && viewKey && binding.viewKey !== viewKey) {
		clearBusinessBinding();
	}
	binding.targetRef = targetRef;
	if (viewKey) binding.viewKey = viewKey;
	persist();
}

export function documentTarget() {
	return binding.targetRef;
}

export function bindDocumentOwner(owner: string, viewKey?: string | null) {
	if (binding.viewKey && viewKey && binding.viewKey !== viewKey) {
		clearBusinessBinding();
		throw new Error("RESUME_ACCESS_ENDED");
	}
	if (binding.owner && binding.owner !== owner) {
		clearBusinessBinding();
		throw new Error("RESUME_ACCESS_ENDED");
	}
	binding.owner = owner;
	if (viewKey) binding.viewKey = viewKey;
	persist();
}

export function syncBusinessViewKey(viewKey: string | null) {
	if (binding.viewKey && viewKey && binding.viewKey !== viewKey) {
		clearBusinessBinding();
		return true;
	}
	return false;
}

export function clearBusinessBinding() {
	sessionStorage.removeItem(documentGrantKey);
	binding = {};
	persist();
}

export function observeShellSignOut(shell: NimiShellElement) {
	const initialState = shell.snapshot;
	const initialScope = resolveSnapshotScope(initialState) ?? shell.scope;
	let activeViewKey = isRevokedSnapshot(initialState)
		? null
		: resolveStableViewKey(undefined, initialState, initialScope);

	const clearIfBound = () => {
		if (hasBusinessBinding()) {
			clearBusinessBinding();
		}
	};

	if (isRevokedSnapshot(initialState) || initialState.identity.status === "signed-out") {
		activeViewKey = null;
		clearIfBound();
	} else {
		syncBusinessViewKey(activeViewKey);
	}

	const onScopeChange = (event: NimiShellEvents["nimi:scope-change"]) => {
		const state = shell.snapshot;
		const { scope, viewKey: detailViewKey, retained, reason } = event.detail;
		if (reason === "revoked" || isRevokedSnapshot(state)) {
			activeViewKey = null;
			clearIfBound();
			return;
		}
		const viewKey = resolveStableViewKey(detailViewKey, state, scope);
		const crossAccount = Boolean(activeViewKey && viewKey && activeViewKey !== viewKey);
		if (crossAccount) {
			clearBusinessBinding();
			activeViewKey = viewKey;
			return;
		}
		if (viewKey) {
			syncBusinessViewKey(viewKey);
			activeViewKey = viewKey;
		}
		if (retained || reason === "transient-disconnect") {
			return;
		}
		if (reason === "signed-out" || reason === "session-changed") {
			activeViewKey = null;
			clearIfBound();
		}
	};

	const onStateChange = (event: NimiShellEvents["nimi:state-change"]) => {
		const state = event.detail?.snapshot ?? shell.snapshot;
		if (isRevokedSnapshot(state)) {
			activeViewKey = null;
			clearIfBound();
			return;
		}
		const explicitSignOut = state.runtime.status === "disconnected" && state.runtime.reason === "signed-out";
		if (explicitSignOut || state.busy === "sign-out" || state.identity.status === "signed-out") {
			if (explicitSignOut || state.identity.status === "signed-out") activeViewKey = null;
			clearIfBound();
			return;
		}
		const scope = resolveSnapshotScope(state);
		const currentViewKey = resolveStableViewKey(undefined, state, scope);
		if (activeViewKey && currentViewKey && activeViewKey !== currentViewKey) {
			clearBusinessBinding();
			activeViewKey = currentViewKey;
		} else if (currentViewKey) {
			syncBusinessViewKey(currentViewKey);
			activeViewKey = currentViewKey;
		}
	};

	const onRevoked = () => {
		activeViewKey = null;
		clearIfBound();
	};

	shell.addEventListener("nimi:scope-change", onScopeChange);
	shell.addEventListener("nimi:state-change", onStateChange);
	shell.addEventListener("nimi:revoked", onRevoked);
	return () => {
		shell.removeEventListener("nimi:scope-change", onScopeChange);
		shell.removeEventListener("nimi:state-change", onStateChange);
		shell.removeEventListener("nimi:revoked", onRevoked);
	};
}
