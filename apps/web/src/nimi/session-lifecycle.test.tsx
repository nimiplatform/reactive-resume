import type {
	NimiAppScope,
	NimiAppSessionSnapshot,
	NimiScopeChangeReason,
	NimiShellElement,
} from "@nimiplatform/app-shell";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import {
	bindDocumentOwner,
	bindDocumentTarget,
	clearBusinessBinding,
	documentGrantKey,
	documentTarget,
	observeShellSignOut,
	resolveStableViewKey,
} from "./business-binding";
import { mountResume } from "./mount";

vi.mock("../libs/locale", () => ({
	loadLocale: async () => {
		i18n.loadAndActivate({ locale: "en-US", messages: {} });
	},
}));
vi.mock("../features/resume/export/pdf-document", () => ({ createResumePdfBlob: async () => new Blob() }));
vi.mock("../features/resume/preview/preview.browser", () => ({ ResumePreviewClient: () => null }));
vi.mock("../components/input/rich-text-extensions", () => ({ richTextExtensions: [] }));
vi.mock("@tiptap/react", () => ({ useEditor: () => null, EditorContent: () => null }));

function createFakeShell(initialSnapshot: NimiAppSessionSnapshot, initialScope: NimiAppScope | null = null) {
	const shell = document.createElement("nimi-shell") as unknown as NimiShellElement & {
		ready: boolean;
		bootstrap: Record<string, unknown>;
		snapshot: NimiAppSessionSnapshot;
		scope: NimiAppScope | null;
		setDeclaredSlots: NimiShellElement["setDeclaredSlots"];
		openCenter: NimiShellElement["openCenter"];
		requireRuntime: NimiShellElement["requireRuntime"];
	};
	shell.ready = true;
	shell.bootstrap = { accessMode: "guest-preview", aiSlots: [] };
	shell.snapshot = initialSnapshot;
	shell.scope = initialScope;
	shell.setDeclaredSlots = vi.fn<NimiShellElement["setDeclaredSlots"]>();
	shell.openCenter = vi.fn<NimiShellElement["openCenter"]>();
	shell.requireRuntime = vi.fn<NimiShellElement["requireRuntime"]>(() =>
		shell.scope
			? { ok: true as const, scope: shell.scope }
			: {
					ok: false as const,
					reason: "signed-out" as const,
					reasonCode: "NIMI_CONNECTION_REQUIRED" as const,
					prompted: true,
				},
	);
	document.body.appendChild(shell as unknown as HTMLElement);
	return shell;
}

function makeScope(viewKey: string, client: Record<string, unknown> = {}): NimiAppScope {
	return {
		viewKey,
		signal: new AbortController().signal,
		features: { modelSettings: true, storage: true, integration: true },
		client,
	} as unknown as NimiAppScope;
}

afterEach(() => {
	cleanup();
	clearBusinessBinding();
	document.body.innerHTML = "";
	vi.restoreAllMocks();
});

it("keeps Web view.viewKey distinct from scope.viewKey and identity.viewKey across transient-disconnect reconnect, and clears on cross-account switch or signed-out", () => {
	const scope1 = makeScope("connection-1");
	const identitySignalA = new AbortController().signal;
	const shell = createFakeShell(
		{
			webView: null,
			pendingRevocation: false,
			identity: {
				status: "signed-in",
				user: { displayName: "A", accountId: "a" },
				viewKey: "identity-1",
				signal: identitySignalA,
			},
			runtime: { status: "connected", scope: scope1 },
			busy: "none",
			issue: null,
			revoked: false,
			view: { viewKey: "web-1-1", scope: scope1 },
		},
		scope1,
	);
	const unobserve = observeShellSignOut(shell);
	try {
		bindDocumentTarget("pc-a", "web-1-1");
		bindDocumentOwner("owner-a", "web-1-1");
		sessionStorage.setItem(documentGrantKey, "grant-a");

		// Same-tick nimi:state-change must resolve web-1-1 (never connection-1 or identity-1)
		shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
		expect(sessionStorage.getItem(documentGrantKey)).toBe("grant-a");
		expect(documentTarget()).toBe("pc-a");

		// Transient disconnect keeps retained grant and binding
		shell.scope = null;
		shell.snapshot = {
			...shell.snapshot,
			runtime: { status: "recovering" },
			view: { viewKey: "web-1-1", scope: null },
		};
		shell.dispatchEvent(
			new CustomEvent("nimi:scope-change", {
				detail: {
					scope: null,
					viewKey: "web-1-1",
					retained: true,
					reason: "transient-disconnect" as NimiScopeChangeReason,
				},
			}),
		);
		shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
		expect(sessionStorage.getItem(documentGrantKey)).toBe("grant-a");
		expect(documentTarget()).toBe("pc-a");

		// Reconnect with a new connection-2 scope under the SAME web-1-1 view preserves grant & binding
		const scope2 = makeScope("connection-2");
		shell.scope = scope2;
		shell.snapshot = {
			...shell.snapshot,
			runtime: { status: "connected", scope: scope2 },
			view: { viewKey: "web-1-1", scope: scope2 },
		};
		shell.dispatchEvent(
			new CustomEvent("nimi:scope-change", {
				detail: {
					scope: scope2,
					viewKey: "web-1-1",
					retained: true,
					reason: "connected" as NimiScopeChangeReason,
				},
			}),
		);
		shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
		expect(sessionStorage.getItem(documentGrantKey)).toBe("grant-a");
		expect(documentTarget()).toBe("pc-a");

		// Cross-account view.viewKey change clears previous account binding immediately
		const scopeB = makeScope("connection-3");
		shell.scope = scopeB;
		shell.snapshot = {
			webView: null,
			pendingRevocation: false,
			identity: {
				status: "signed-in",
				user: { displayName: "B", accountId: "b" },
				viewKey: "identity-2",
				signal: new AbortController().signal,
			},
			runtime: { status: "connected", scope: scopeB },
			busy: "none",
			issue: null,
			revoked: false,
			view: { viewKey: "web-2-3", scope: scopeB },
		};
		shell.dispatchEvent(
			new CustomEvent("nimi:scope-change", {
				detail: { scope: scopeB, viewKey: "web-2-3", retained: false, reason: "connected" as NimiScopeChangeReason },
			}),
		);
		expect(sessionStorage.getItem(documentGrantKey)).toBeNull();
		expect(documentTarget()).toBeUndefined();

		// Re-bind for account B, then explicit signed-out clears binding
		bindDocumentTarget("pc-b", "web-2-3");
		bindDocumentOwner("owner-b", "web-2-3");
		sessionStorage.setItem(documentGrantKey, "grant-b");
		shell.scope = null;
		shell.snapshot = {
			webView: null,
			pendingRevocation: false,
			identity: { status: "signed-out" },
			runtime: { status: "disconnected", reason: "signed-out" },
			busy: "none",
			issue: null,
			revoked: false,
			view: null,
		};
		shell.dispatchEvent(
			new CustomEvent("nimi:scope-change", {
				detail: { scope: null, viewKey: null, retained: false, reason: "signed-out" as NimiScopeChangeReason },
			}),
		);
		expect(sessionStorage.getItem(documentGrantKey)).toBeNull();
		expect(documentTarget()).toBeUndefined();
	} finally {
		unobserve();
	}
});

it("keeps Desktop (scope-backed view) viewKey consistent across nimi:scope-change and same-tick nimi:state-change without comparing against identity.viewKey", () => {
	const scope1 = makeScope("connection-1");
	const snapshot: NimiAppSessionSnapshot = {
		webView: null,
		pendingRevocation: false,
		identity: {
			status: "signed-in",
			user: { displayName: "Desktop User", accountId: "acct-d" },
			viewKey: "identity-1",
			signal: new AbortController().signal,
		},
		runtime: { status: "connected", scope: scope1 },
		busy: "none",
		issue: null,
		revoked: false,
		view: { viewKey: scope1.viewKey, scope: scope1 },
	};
	expect(resolveStableViewKey("connection-1", snapshot, scope1)).toBe("connection-1");
	expect(resolveStableViewKey(undefined, snapshot, scope1)).toBe("connection-1");
	expect(resolveStableViewKey(undefined, snapshot, scope1)).not.toBe("identity-1");
});

it("clears private state and returns cleanly to Guest Sample Editor on nimi:state-change-only explicit signed-out after manual-disconnect", async () => {
	const appRoot = document.createElement("div");
	appRoot.id = "app";
	document.body.appendChild(appRoot);

	const scopeA = makeScope("connection-1");
	const identitySignalA = new AbortController().signal;
	const shell = createFakeShell(
		{
			webView: null,
			pendingRevocation: false,
			identity: {
				status: "signed-in",
				user: { displayName: "A", accountId: "a" },
				viewKey: "identity-1",
				signal: identitySignalA,
			},
			runtime: { status: "connected", scope: scopeA },
			busy: "none",
			issue: null,
			revoked: false,
			view: { viewKey: "web-1-1", scope: scopeA },
		},
		scopeA,
	);

	// Pre-bind a personal document grant for account A
	bindDocumentTarget("pc-a", "web-1-1");
	bindDocumentOwner("owner-a", "web-1-1");
	sessionStorage.setItem(documentGrantKey, "grant-a");

	let dispose: (() => void) | undefined;
	await act(async () => {
		dispose = mountResume({ carrier: "web" });
	});
	try {
		// Step 1: manual-disconnect sets scope=null, viewKey=null, retained=false
		await act(async () => {
			shell.scope = null;
			shell.snapshot = {
				webView: null,
				pendingRevocation: false,
				identity: {
					status: "signed-in",
					user: { displayName: "A", accountId: "a" },
					viewKey: "identity-1",
					signal: identitySignalA,
				},
				runtime: { status: "disconnected", reason: "manual-disconnect" },
				busy: "none",
				issue: null,
				revoked: false,
				view: null,
			};
			shell.dispatchEvent(
				new CustomEvent("nimi:scope-change", {
					detail: { scope: null, viewKey: null, retained: false, reason: "manual-disconnect" as NimiScopeChangeReason },
				}),
			);
			shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
		});

		// Personal resume is hidden while disconnected (grant still held while signed-in)
		expect(await screen.findByRole("button", { name: "Close resume in this tab" })).toBeTruthy();

		// Step 2: explicit sign-out fires ONLY nimi:state-change (scope & viewKey were already null)
		await act(async () => {
			shell.snapshot = {
				webView: null,
				pendingRevocation: false,
				identity: { status: "signed-out" },
				runtime: { status: "disconnected", reason: "signed-out" },
				busy: "none",
				issue: null,
				revoked: false,
				view: null,
			};
			shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
		});

		expect(sessionStorage.getItem(documentGrantKey)).toBeNull();
		expect(documentTarget()).toBeUndefined();
		expect(
			await screen.findByDisplayValue("Game Developer | Unity & Unreal Engine Specialist", {}, { timeout: 10_000 }),
		).toBeTruthy();
	} finally {
		act(() => {
			dispose?.();
		});
	}
});

it.each(["SHELL_ACCESS_REVOKED"])(
	"locks Light DOM on revocation code %s, prioritizes revoked/revocation codes over signed-out, and recovers only on clean explicit signed-out",
	async (reasonCode) => {
		const appRoot = document.createElement("div");
		appRoot.id = "app";
		document.body.appendChild(appRoot);

		const scopeA = makeScope("connection-1");
		const shell = createFakeShell(
			{
				webView: null,
				pendingRevocation: false,
				identity: {
					status: "signed-in",
					user: { displayName: "A", accountId: "a" },
					viewKey: "identity-1",
					signal: new AbortController().signal,
				},
				runtime: { status: "connected", scope: scopeA },
				busy: "none",
				issue: null,
				revoked: false,
				view: { viewKey: "web-1-1", scope: scopeA },
			},
			scopeA,
		);

		let dispose: (() => void) | undefined;
		await act(async () => {
			dispose = mountResume({ carrier: "web" });
		});
		try {
			expect(
				await screen.findByDisplayValue("Game Developer | Unity & Unreal Engine Specialist", {}, { timeout: 10_000 }),
			).toBeTruthy();

			bindDocumentTarget("pc-a", "web-1-1");
			sessionStorage.setItem(documentGrantKey, "grant-a");

			// Revocation via nimi:state-change with reasonCode (even without revoked or nimi:revoked)
			await act(async () => {
				shell.scope = null;
				shell.snapshot = {
					webView: null,
					pendingRevocation: false,
					identity: { status: "signed-out" },
					runtime: { status: "disconnected" },
					busy: "none",
					issue: { area: "runtime", message: "Revoked", reasonCode },
					revoked: true,
					view: null,
				};
				shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
			});
			await waitFor(() => {
				expect(screen.queryByDisplayValue("Game Developer | Unity & Unreal Engine Specialist")).toBeNull();
			});
			expect(sessionStorage.getItem(documentGrantKey)).toBeNull();
			expect(documentTarget()).toBeUndefined();

			// While revoked is STILL true (e.g. sign-out in progress or failed), runtime.reason === "signed-out" MUST NOT unlock Light DOM
			await act(async () => {
				shell.snapshot = {
					webView: null,
					pendingRevocation: false,
					identity: { status: "signed-out" },
					runtime: { status: "disconnected", reason: "signed-out" },
					busy: "sign-out",
					issue: null,
					revoked: true,
					view: null,
				};
				shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
			});
			expect(screen.queryByDisplayValue("Game Developer | Unity & Unreal Engine Specialist")).toBeNull();

			// Clean explicit sign-out (nimi:state-change only, revoked false, issue null) clears revocation latch
			await act(async () => {
				shell.snapshot = {
					webView: null,
					pendingRevocation: false,
					identity: { status: "signed-out" },
					runtime: { status: "disconnected", reason: "signed-out" },
					busy: "none",
					issue: null,
					revoked: false,
					view: null,
				};
				shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
			});
			expect(
				await screen.findByDisplayValue("Game Developer | Unity & Unreal Engine Specialist", {}, { timeout: 10_000 }),
			).toBeTruthy();
		} finally {
			act(() => {
				dispose?.();
			});
		}
	},
);

it("binds Web PC document connection using view.viewKey (web-*-*) rather than connection-1 so resume.read succeeds", async () => {
	const appRoot = document.createElement("div");
	appRoot.id = "app";
	document.body.appendChild(appRoot);

	const resumeDoc = {
		owner: "owner-a",
		account: "Example",
		name: "Personal Resume",
		updatedAt: "2026-01-01T00:00:00.000Z",
		data: { basics: { headline: "Staff Engineer" }, summary: { content: "<p>Hello</p>" } },
	};
	const integration = {
		listCatalog: async () => [
			{
				targetRef: "pc-a",
				integrationId: "io.github.nimiplatform.reactive-resume.document.v2",
				available: true,
				permittedOperations: ["resume.status", "resume.read", "resume.save"],
			},
		],
		invoke: vi.fn(async ({ operation }: { operation: string }) => ({
			status: "completed",
			callId: "call-1",
			resultJson: JSON.stringify(operation === "resume.status" ? { state: "active", grant: "grant-1" } : resumeDoc),
		})),
		getCall: vi.fn(),
		cancelCall: vi.fn(),
	};
	const scope1 = makeScope("connection-1", { integration });
	const shell = createFakeShell(
		{
			webView: null,
			pendingRevocation: false,
			identity: {
				status: "signed-in",
				user: { displayName: "A", accountId: "a" },
				viewKey: "identity-1",
				signal: new AbortController().signal,
			},
			runtime: { status: "connected", scope: scope1 },
			busy: "none",
			issue: null,
			revoked: false,
			view: { viewKey: "web-1-1", scope: scope1 },
		},
		scope1,
	);

	let dispose: (() => void) | undefined;
	await act(async () => {
		dispose = mountResume({ carrier: "web" });
	});
	try {
		const connectButton = await screen.findByRole("button", { name: "Request connection" });
		fireEvent.click(connectButton);
		expect(await screen.findByDisplayValue("Staff Engineer")).toBeTruthy();
		expect(sessionStorage.getItem(documentGrantKey)).toBe("grant-1");
		expect(documentTarget()).toBe("pc-a");

		// A subsequent nimi:state-change with web-1-1 must NOT wipe the opened document
		await act(async () => {
			shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
		});
		expect(screen.getByDisplayValue("Staff Engineer")).toBeTruthy();
		expect(sessionStorage.getItem(documentGrantKey)).toBe("grant-1");
	} finally {
		act(() => {
			dispose?.();
		});
	}
});

it("keeps Light DOM locked on unexpected session loss when same-tick nimi:state-change lacks explicit runtime.reason signed-out", async () => {
	const appRoot = document.createElement("div");
	appRoot.id = "app";
	document.body.appendChild(appRoot);

	const scopeA = makeScope("connection-1");
	const shell = createFakeShell(
		{
			webView: null,
			pendingRevocation: false,
			identity: {
				status: "signed-in",
				user: { displayName: "A", accountId: "a" },
				viewKey: "identity-1",
				signal: new AbortController().signal,
			},
			runtime: { status: "connected", scope: scopeA },
			busy: "none",
			issue: null,
			revoked: false,
			view: { viewKey: "web-1-1", scope: scopeA },
		},
		scopeA,
	);

	let dispose: (() => void) | undefined;
	await act(async () => {
		dispose = mountResume({ carrier: "web" });
	});
	try {
		expect(await screen.findByDisplayValue("Game Developer | Unity & Unreal Engine Specialist")).toBeTruthy();

		await act(async () => {
			shell.scope = null;
			shell.snapshot = {
				webView: null,
				pendingRevocation: false,
				identity: { status: "signed-out" },
				runtime: { status: "disconnected" },
				busy: "none",
				issue: null,
				revoked: false,
				view: null,
			};
			shell.dispatchEvent(new CustomEvent("nimi:revoked", { detail: {} }));
			shell.dispatchEvent(
				new CustomEvent("nimi:scope-change", {
					detail: { scope: null, viewKey: null, retained: false, reason: "revoked" as NimiScopeChangeReason },
				}),
			);
			shell.dispatchEvent(new CustomEvent("nimi:state-change", { detail: { snapshot: shell.snapshot } }));
		});

		await waitFor(() => {
			expect(screen.queryByDisplayValue("Game Developer | Unity & Unreal Engine Specialist")).toBeNull();
		});
	} finally {
		act(() => {
			dispose?.();
		});
	}
});
