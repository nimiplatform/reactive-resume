import type { NimiAppScope, NimiAppSession } from "@nimiplatform/kit/core/app-session";
import { NimiAppAccessGate, NimiAppSessionProvider } from "@nimiplatform/kit/auth/app";
import { AppModelConfigSurface } from "@nimiplatform/kit/features/model-config";
import { NimiThemeProvider, TooltipProvider } from "@nimiplatform/kit/ui";
import { NimiAppChrome } from "@nimiplatform/kit/ui/app-chrome";
import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ResumeModelSettingsContext } from "../features/settings/ai/model-settings-context";
import "./styles.css";

const Product = lazy(async () => {
	const [{ RouterProvider, createHashHistory }, { getRouter }, { receivePostingCapture }, { trackInputModality }] =
		await Promise.all([
			import("@tanstack/react-router"),
			import("../router"),
			import("../features/applications/capture"),
			import("../libs/input-modality"),
		]);
	trackInputModality();
	receivePostingCapture();
	return {
		default: function ResumeWorkspace({ desktop }: { desktop: boolean }) {
			const [router, setRouter] = useState<Awaited<ReturnType<typeof getRouter>>>();
			const [error, setError] = useState<string>();
			useEffect(() => {
				let active = true;
				const open = async () => {
					if (desktop) {
						const { invokeShell } = await import("@nimiplatform/kit/shell/renderer/bridge");
						const result = await invokeShell<{ ready: boolean; message?: string }>("resume.workspace", {});
						if (!result.ready) throw new Error(result.message);
					}
					return getRouter(desktop ? createHashHistory() : undefined);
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
			}, [desktop]);
			if (error) return <p role="alert">{error}</p>;
			return router ? <RouterProvider router={router} /> : null;
		},
	};
});

const language = navigator.language.startsWith("zh") ? "zh" : "en";
const title = language === "zh" ? "模型设置" : "Model settings";

function Workspace({ scope, desktop = false }: { scope: NimiAppScope | null; desktop?: boolean }) {
	const [settings, setSettings] = useState(false);

	return (
		<>
			<header hidden={settings} className="flex items-center justify-end px-3 py-1">
				<button type="button" disabled={!scope} onClick={() => setSettings(true)}>
					{title}
				</button>
			</header>
			{settings && (
				<section aria-label={title} className="mx-auto min-h-0 w-full max-w-3xl flex-1 overflow-y-auto p-5">
					<div className="flex items-center justify-between">
						<h2>{title}</h2>
						<button type="button" onClick={() => setSettings(false)}>
							{language === "zh" ? "关闭" : "Close"}
						</button>
					</div>
					{scope && (
						<AppModelConfigSurface
							appId="io.github.nimiplatform.reactive-resume"
							scope={scope}
							language={language}
							capabilityContracts={["text.generate", "audio.transcribe", "audio.synthesize"]}
							contentLayer="dialog"
						/>
					)}
				</section>
			)}
			<div hidden={settings} className="relative isolate min-h-0 flex-1 overflow-auto [contain:layout_paint]">
				<Suspense fallback={null}>
					<ResumeModelSettingsContext.Provider value={scope ? () => setSettings(true) : null}>
						<Product desktop={desktop} />
					</ResumeModelSettingsContext.Provider>
				</Suspense>
			</div>
		</>
	);
}

export function mountResume(session: NimiAppSession, platform: "desktop" | "web") {
	const element = document.getElementById("app");
	if (!element) throw new Error("Missing resume workspace element.");
	const root = createRoot(element);
	root.render(
		<NimiThemeProvider accentPack="nimi-accent">
			<TooltipProvider>
				<NimiAppSessionProvider session={session}>
					<div className="flex h-dvh min-h-0 flex-col">
						{platform === "desktop" && (
							<NimiAppChrome
								metadata={{ name: "Reactive Resume", version: __APP_VERSION__, license: "MIT" }}
								locale={language}
							/>
						)}
						{platform === "web" ? (
							<NimiAppAccessGate
								title="Reactive Resume"
								language={language}
								webApp={{
									description:
										language === "zh"
											? "Nimi 登录用于连接主 PC。简历保存在独立的 Reactive Resume 业务账号中。"
											: "Nimi connects you to your primary PC. Your resumes belong to a separate Reactive Resume account.",
								}}
								retainWebView
							>
								{() => (
									<main className="mx-auto max-w-xl p-6">
										<h1>{language === "zh" ? "浏览器工作区尚未开放" : "Browser workspace unavailable"}</h1>
										<p>
											{language === "zh"
												? "请在主 PC 的桌面版登录 Reactive Resume 并编辑简历。浏览器端尚不能验证这个业务账号。"
												: "Sign into Reactive Resume in the desktop app on your primary PC to edit your documents. This browser cannot yet verify that account."}
										</p>
									</main>
								)}
							</NimiAppAccessGate>
						) : (
							<NimiAppAccessGate title="Reactive Resume" language={language}>
								{(scope) => <Workspace scope={scope} desktop />}
							</NimiAppAccessGate>
						)}
					</div>
				</NimiAppSessionProvider>
			</TooltipProvider>
		</NimiThemeProvider>,
	);
	void session.start();
	return () => {
		root.unmount();
		session.dispose();
	};
}
