import { i18n } from "@lingui/core";
import {
	getNimiShell,
	waitForNimiShell,
	type NimiAppScope,
	type NimiAppSessionSnapshot,
	type NimiShellElement,
} from "@nimiplatform/app-shell";
import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { aiActionLabel } from "../features/ai/usage";
import { ResumeModelSettingsContext, type ResumeModelSlot } from "../features/settings/ai/model-settings-context";
import { observeShellSignOut } from "./business-binding";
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

function useNimiShellState(carrier: "desktop" | "web") {
	const [state, setState] = useState<{
		shell: NimiShellElement | null;
		snapshot: NimiAppSessionSnapshot | null;
		scope: NimiAppScope | null;
		viewKey: string | null;
	}>(() => {
		const shell = getNimiShell();
		const snapshot = shell?.snapshot ?? null;
		const scope = shell?.scope ?? null;
		const viewKey =
			snapshot?.webView?.viewKey ??
			(snapshot?.runtime.status === "connected" ? snapshot.runtime.scope.viewKey : (scope?.viewKey ?? null));
		return { shell, snapshot, scope, viewKey };
	});

	useEffect(() => {
		const controller = new AbortController();
		let attached: NimiShellElement | null = null;
		let unobserveSignOut: (() => void) | null = null;

		const sync = (shell: NimiShellElement, explicitViewKey?: string | null) => {
			const snapshot = shell.snapshot;
			const scope = shell.scope;
			const viewKey =
				explicitViewKey ??
				snapshot.webView?.viewKey ??
				(snapshot.runtime.status === "connected" ? snapshot.runtime.scope.viewKey : (scope?.viewKey ?? null));
			setState({ shell, snapshot, scope, viewKey });
		};
		const onStateChange = () => {
			if (attached) sync(attached);
		};
		const onScopeChange = (
			event: CustomEvent<{ readonly scope: NimiAppScope | null; readonly viewKey: string | null }>,
		) => {
			if (attached) sync(attached, event.detail?.viewKey);
		};

		void waitForNimiShell({ signal: controller.signal, timeoutMs: 0 })
			.then((shell) => {
				if (controller.signal.aborted) return;
				attached = shell;
				sync(shell);
				shell.addEventListener("nimi:state-change", onStateChange);
				shell.addEventListener("nimi:scope-change", onScopeChange);
				if (carrier === "web") {
					unobserveSignOut = observeShellSignOut(shell);
				}
			})
			.catch(() => undefined);

		return () => {
			controller.abort();
			unobserveSignOut?.();
			if (attached) {
				attached.removeEventListener("nimi:state-change", onStateChange);
				attached.removeEventListener("nimi:scope-change", onScopeChange);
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
	const { shell, snapshot, scope, viewKey } = useNimiShellState(carrier);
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

	if (!identitySignal || snapshot?.pendingRevocation) return null;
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
						) : viewKey ? (
							<BrowserEditor key={viewKey} scope={scope} identitySignal={identitySignal} />
						) : null}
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
