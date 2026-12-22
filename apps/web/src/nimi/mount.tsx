import { i18n } from "@lingui/core";
import {
	getNimiShell,
	waitForNimiShell,
	type NimiAppScope,
	type NimiAppSessionSnapshot,
	type NimiScopeChangeReason,
	type NimiShellElement,
	type NimiShellEvents,
} from "@nimiplatform/app-shell";
import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { aiActionLabel } from "../features/ai/usage";
import { ResumeModelSettingsContext, type ResumeModelSlot } from "../features/settings/ai/model-settings-context";
import {
	clearBusinessBinding,
	hasBusinessBinding,
	isRevokedSnapshot,
	observeShellSignOut,
	resolveSnapshotScope,
	resolveStableViewKey,
	syncBusinessViewKey,
} from "./business-binding";
import { DesktopShellInvokeContext, type DesktopShellInvoke } from "./desktop-bridge-context";
import "./styles.css";

const BrowserEditor = lazy(() => import("./browser-editor"));

const Product = lazy(async () => {
	const [
		{ RouterProvider, createHashHistory },
		{ getRouter },
		{ receivePostingCapture },
		{ trackInputModality },
		{ orpc },
	] = await Promise.all([
		import("@tanstack/react-router"),
		import("../router"),
		import("../features/applications/capture"),
		import("../libs/input-modality"),
		import("../libs/orpc/client"),
	]);
	trackInputModality();
	receivePostingCapture();
	return {
		default: function ResumeWorkspace({
			invokeDesktopCommand,
		}: {
			invokeDesktopCommand?: DesktopShellInvoke | undefined;
		}) {
			const [router, setRouter] = useState<Awaited<ReturnType<typeof getRouter>>>();
			const [error, setError] = useState<string>();
			useEffect(() => {
				let active = true;
				const open = async () => {
					if (invokeDesktopCommand) {
						const result = await invokeDesktopCommand<{ ready: boolean; message?: string }>("resume.workspace", {});
						if (!result.ready) throw new Error(result.message);
					}
					return getRouter(createHashHistory());
				};
				void open().then(
					(value) => {
						if (active) setRouter(value);
					},
					(cause) => {
						if (active) setError(cause instanceof Error ? cause.message : String(cause));
					},
				);
				return () => {
					active = false;
				};
			}, [invokeDesktopCommand]);
			useEffect(() => {
				if (!router) return;
				const refresh = () => {
					void router.options.context.queryClient.invalidateQueries({ queryKey: orpc.aiProviders.list.queryKey() });
				};
				document.addEventListener("nimi:slot-change", refresh);
				return () => document.removeEventListener("nimi:slot-change", refresh);
			}, [router]);
			if (error) return <p role="alert">{error}</p>;
			return router ? <RouterProvider router={router} /> : null;
		},
	};
});

const zh = navigator.language.toLowerCase().startsWith("zh");

function isExplicitSignOut(snapshot: NimiAppSessionSnapshot | null): boolean {
	return snapshot?.runtime.status === "disconnected" && snapshot.runtime.reason === "signed-out";
}

type NimiShellViewState = {
	shell: NimiShellElement | null;
	snapshot: NimiAppSessionSnapshot | null;
	scope: NimiAppScope | null;
	viewKey: string | null;
	retained: boolean;
	reason: NimiScopeChangeReason | null;
	revoked: boolean;
	sessionEpoch: number;
};

function useNimiShellState(carrier: "desktop" | "web") {
	const [state, setState] = useState<NimiShellViewState>(() => {
		const shell = getNimiShell();
		const snapshot = shell?.snapshot ?? null;
		const scope = snapshot ? resolveSnapshotScope(snapshot) : (shell?.scope ?? null);
		const revoked = isRevokedSnapshot(snapshot);
		const viewKey = revoked ? null : resolveStableViewKey(undefined, snapshot, scope);
		return {
			shell,
			snapshot,
			scope: revoked ? null : scope,
			viewKey,
			retained: revoked ? false : Boolean(snapshot?.webView),
			reason: revoked ? "revoked" : null,
			revoked,
			sessionEpoch: 0,
		};
	});

	useEffect(() => {
		const controller = new AbortController();
		let attached: NimiShellElement | null = null;
		let unobserveSignOut: (() => void) | null = null;
		let lastPrivateViewKey: string | null = null;
		let hadPrivateSession = false;
		let previousIdentityStatus: NimiAppSessionSnapshot["identity"]["status"] | null = null;

		const syncFromSnapshot = (
			shell: NimiShellElement,
			detail?: {
				readonly scope: NimiAppScope | null;
				readonly viewKey: string | null;
				readonly retained: boolean;
				readonly reason: NimiScopeChangeReason;
			},
			eventSnapshot?: NimiAppSessionSnapshot,
		) => {
			const snapshot = eventSnapshot ?? shell.snapshot;
			const scope = detail ? detail.scope : resolveSnapshotScope(snapshot);
			const viewKey = resolveStableViewKey(detail?.viewKey, snapshot, scope);

			// Check pendingRevocation and all 6 @nimiplatform/app-shell@0.27.0 revocation reason codes FIRST.
			const revokedNow = detail?.reason === "revoked" || isRevokedSnapshot(snapshot);
			const explicitSignOut = !revokedNow && (detail?.reason === "signed-out" || isExplicitSignOut(snapshot));
			const crossAccount = !revokedNow && Boolean(lastPrivateViewKey && viewKey && lastPrivateViewKey !== viewKey);
			const hadPrivate =
				hadPrivateSession || lastPrivateViewKey !== null || (carrier === "web" && hasBusinessBinding());
			const privateEnded =
				revokedNow ||
				explicitSignOut ||
				(detail !== undefined && !detail.retained && detail.reason === "session-changed") ||
				(snapshot.identity.status === "signed-out" && hadPrivate);
			const shouldResetPrivate = crossAccount || (privateEnded && hadPrivate);

			if (revokedNow || privateEnded) {
				if (carrier === "web") clearBusinessBinding();
				lastPrivateViewKey = null;
				hadPrivateSession = false;
			} else {
				if (crossAccount && carrier === "web") clearBusinessBinding();
				if (viewKey) {
					if (carrier === "web") syncBusinessViewKey(viewKey);
					lastPrivateViewKey = viewKey;
					hadPrivateSession = true;
				} else if (snapshot.identity.status === "signed-in") {
					hadPrivateSession = true;
				}
			}

			const prevIdentity = previousIdentityStatus;
			previousIdentityStatus = snapshot.identity.status;

			setState((previous) => {
				let revoked = previous.revoked;
				if (revokedNow) {
					revoked = true;
				} else if (explicitSignOut) {
					revoked = false;
				} else if (
					snapshot.identity.status === "signed-in" &&
					(detail?.reason === "connected" ||
						snapshot.runtime.status === "connected" ||
						(prevIdentity !== null && prevIdentity !== "signed-in"))
				) {
					revoked = false;
				}
				const resetOnRevokeClear = explicitSignOut && previous.revoked;
				return {
					shell,
					snapshot,
					scope: revoked ? null : scope,
					viewKey: revoked ? null : viewKey,
					retained: revoked ? false : detail ? detail.retained : Boolean(snapshot.webView),
					reason: revokedNow ? "revoked" : explicitSignOut ? "signed-out" : detail ? detail.reason : previous.reason,
					revoked,
					sessionEpoch: shouldResetPrivate || resetOnRevokeClear ? previous.sessionEpoch + 1 : previous.sessionEpoch,
				};
			});
		};

		const onStateChange = (event: NimiShellEvents["nimi:state-change"]) => {
			if (attached) syncFromSnapshot(attached, undefined, event.detail?.snapshot);
		};
		const onScopeChange = (event: NimiShellEvents["nimi:scope-change"]) => {
			if (attached) syncFromSnapshot(attached, event.detail);
		};
		const onRevoked = () => {
			if (!attached) return;
			const hadPrivate =
				hadPrivateSession || lastPrivateViewKey !== null || (carrier === "web" && hasBusinessBinding());
			if (carrier === "web") clearBusinessBinding();
			lastPrivateViewKey = null;
			hadPrivateSession = false;
			const shell = attached;
			setState((previous) => ({
				...previous,
				shell,
				snapshot: shell.snapshot,
				scope: null,
				viewKey: null,
				retained: false,
				reason: "revoked",
				revoked: true,
				sessionEpoch: hadPrivate ? previous.sessionEpoch + 1 : previous.sessionEpoch,
			}));
		};

		void waitForNimiShell({ signal: controller.signal, timeoutMs: 0 })
			.then((shell) => {
				if (controller.signal.aborted) return;
				attached = shell;
				if (carrier === "web") {
					unobserveSignOut = observeShellSignOut(shell);
				}
				syncFromSnapshot(shell);
				shell.addEventListener("nimi:state-change", onStateChange);
				shell.addEventListener("nimi:scope-change", onScopeChange);
				shell.addEventListener("nimi:revoked", onRevoked);
			})
			.catch(() => undefined);

		return () => {
			controller.abort();
			unobserveSignOut?.();
			if (attached) {
				attached.removeEventListener("nimi:state-change", onStateChange);
				attached.removeEventListener("nimi:scope-change", onScopeChange);
				attached.removeEventListener("nimi:revoked", onRevoked);
			}
		};
	}, [carrier]);

	return state;
}

function ResumeShellFrame({
	carrier,
	invokeDesktopCommand,
}: {
	carrier: "desktop" | "web";
	invokeDesktopCommand?: DesktopShellInvoke | undefined;
}) {
	const desktop = carrier === "desktop";
	const { shell, snapshot, scope, viewKey, revoked, sessionEpoch } = useNimiShellState(carrier);
	useEffect(() => {
		const slots = shell?.bootstrap.aiSlots;
		if (!shell || !slots) return;
		const syncLabels = () => {
			if (!i18n.locale || i18n.locale.startsWith("en")) {
				shell.setDeclaredSlots(slots);
				return;
			}
			const labels: Record<string, string> = {
				main: aiActionLabel("assistant"),
				transcribe: aiActionLabel("transcription"),
				speech: aiActionLabel("speech"),
			};
			shell.setDeclaredSlots(
				slots.map((slot) => {
					const label = labels[slot.slotId];
					return label ? { ...slot, label } : slot;
				}),
			);
		};
		syncLabels();
		return i18n.on("change", syncLabels);
	}, [shell]);
	const identitySignal = snapshot?.identity.status === "signed-in" ? snapshot.identity.signal : null;
	const openModels =
		scope && shell
			? (slotId?: ResumeModelSlot) => shell.openCenter(slotId ? { section: "models", slotId } : { section: "models" })
			: null;

	if (isRevokedSnapshot(snapshot) || revoked) return null;
	if (desktop && !identitySignal) return null;
	return (
		<div className="relative isolate h-dvh min-h-0 overflow-auto [contain:layout_paint]">
			<DesktopShellInvokeContext.Provider value={invokeDesktopCommand ?? null}>
				<ResumeModelSettingsContext.Provider value={openModels}>
					<Suspense fallback={null}>
						{desktop ? (
							scope ? (
								<Product key={viewKey ?? "desktop"} invokeDesktopCommand={invokeDesktopCommand} />
							) : (
								<p role="status" className="rr-shell-status">
									{zh ? "正在连接简历工作区…" : "Connecting to your resumes…"}
								</p>
							)
						) : (
							<BrowserEditor
								key={`web-${sessionEpoch}`}
								scope={scope}
								identitySignal={identitySignal}
								viewKey={viewKey}
							/>
						)}
					</Suspense>
				</ResumeModelSettingsContext.Provider>
			</DesktopShellInvokeContext.Provider>
		</div>
	);
}

export function mountResume(options: {
	carrier: "desktop" | "web";
	invokeDesktopCommand?: DesktopShellInvoke | undefined;
}) {
	const element = document.getElementById("app");
	if (!element) throw new Error("Missing resume workspace element.");
	const root = createRoot(element);
	root.render(<ResumeShellFrame carrier={options.carrier} invokeDesktopCommand={options.invokeDesktopCommand} />);
	return () => {
		root.unmount();
	};
}
