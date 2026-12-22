import type { NimiAppAIConfigSelection } from "@nimiplatform/sdk/ai";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
	getNimiShell,
	requireNimiRuntime,
	type NimiAppScope,
	type NimiRequireRuntimeAction,
	type NimiShellEvents,
} from "@nimiplatform/app-shell";
import { EditorContent, useEditor } from "@tiptap/react";
import { LazyMotion, domAnimation } from "motion/react";
import { useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { richTextExtensions } from "../components/input/rich-text-extensions";
import { toPreviewHtml, hasUnsupportedTableMarkup } from "../components/input/rich-text-markup";
import { createResumePdfBlob } from "../features/resume/export/pdf-document";
import { ResumePreviewClient } from "../features/resume/preview/preview.browser";
import { ResumeModelSettingsContext } from "../features/settings/ai/model-settings-context";
import { loadLocale } from "../libs/locale";
import {
	type BrowserDocument,
	accessEnded,
	callDocument,
	DocumentAccessUnavailable,
	documentIssue,
} from "./browser-document-client";
import { bindDocumentOwner, clearBusinessBinding, documentGrantKey, syncBusinessViewKey } from "./business-binding";

const zh = navigator.language.startsWith("zh");
const t = (en: string, cn: string) => (zh ? cn : en);
const plain = (html: string) => new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";

type EditorProps = {
	scope: NimiAppScope | null;
	identitySignal?: AbortSignal | null;
	viewKey?: string | null;
};

type Draft = { grant: string; revision: string; headline: string; summary: string; proposal: string };
const drafts = new WeakMap<AbortSignal, Draft>();

type WritingModelPrompt = {
	label: string;
	selection: NimiAppAIConfigSelection;
	controller: AbortController;
	scope: NimiAppScope;
};

async function gateNimiRuntime(
	currentScope: NimiAppScope | null,
	options: { feature: string; action: NimiRequireRuntimeAction; slotId?: string },
): Promise<NimiAppScope | null> {
	const shell = getNimiShell();
	if (shell) {
		const gate = await requireNimiRuntime(options);
		return gate.ok ? gate.scope : null;
	}
	if (currentScope && !currentScope.signal.aborted) {
		return currentScope;
	}
	const gate = await requireNimiRuntime(options);
	return gate.ok ? gate.scope : null;
}

async function resolveWritingModelPrompt(
	activeScope: NimiAppScope,
	openModels: ((slotId?: "main" | "transcribe" | "speech") => void) | null,
): Promise<{ prompt?: WritingModelPrompt; notice?: string }> {
	const snapshot = await activeScope.client.aiConfig.get({ slotId: "main" });
	if (activeScope.signal.aborted) return {};
	const target = snapshot.effectiveSelections.find((item) => item.capabilityContract === "text.generate");
	const resource = target?.resource;
	if (target?.state !== "ready" || !resource || snapshot.revision === "0") {
		openModels?.("main");
		return {
			notice: openModels ? "" : t("Choose a writing model to get a suggestion.", "请先选择写作模型，再获取摘要建议。"),
		};
	}
	const label =
		resource.oneofKind === "local"
			? resource.local.label
			: resource.oneofKind === "cloud"
				? resource.cloud.target.label
				: resource.external.target.displayName;
	return {
		prompt: {
			label,
			controller: new AbortController(),
			scope: activeScope,
			selection: {
				slotId: "main",
				expectedRevision: snapshot.revision,
				...(resource.oneofKind === "local" && target.localLoadoutRevision
					? {
							expectedLocalLoadoutRef: resource.local.loadoutRef,
							expectedLocalLoadoutRevision: target.localLoadoutRevision,
						}
					: {}),
			},
		},
	};
}

async function executeSummarySuggestion(
	prompt: WritingModelPrompt,
	headline: string,
	summaryHtml: string,
	signal: AbortSignal,
) {
	const executed = await prompt.scope.client.ai.scenario.execute(
		{
			type: "text-generate",
			messages: [
				{
					role: "system",
					text: t(
						"Rewrite the summary in its original language. Keep the specific work and results in the supplied headline and summary. Do not invent skills, numbers or experience. Return just the revised paragraph.",
						"用原文语言改写职业摘要，保留职位和原文中的实际工作与成果。不要添加原文没有的技能、数字或经历。只返回改写后的段落。",
					),
				},
				{ role: "user", text: JSON.stringify({ headline, summary: plain(summaryHtml) }) },
			],
		},
		{ signal, selection: prompt.selection },
	);
	signal.throwIfAborted();
	const suggestion =
		executed.output.type === "text-generate"
			? executed.output.items
					.filter((item): item is Extract<typeof item, { type: "text" }> => item.type === "text")
					.map((item) => item.text)
					.join("")
					.trim()
			: "";
	if (executed.output.type !== "text-generate" || executed.output.finishReason !== "stop" || !suggestion)
		throw new Error(t("The model did not return a complete suggestion.", "模型没有返回完整建议。"));
	return suggestion;
}

function SampleEditor({
	scope,
	locale,
	pending,
	check,
	message,
	onRequestConnection,
}: {
	scope: NimiAppScope | null;
	locale: boolean;
	pending: boolean;
	check: string;
	message: string;
	onRequestConnection: () => Promise<void>;
}) {
	const initialExperience = sampleResumeData.sections.experience.items[0];
	const [headline, setHeadline] = useState(sampleResumeData.basics.headline);
	const [summary, setSummary] = useState(sampleResumeData.summary.content);
	const [position, setPosition] = useState(initialExperience?.position ?? "");
	const [company, setCompany] = useState(initialExperience?.company ?? "");
	const [period, setPeriod] = useState(initialExperience?.period ?? "");
	const [busy, setBusy] = useState("");
	const [notice, setNotice] = useState("");
	const [proposal, setProposal] = useState("");
	const [ask, setAsk] = useState<WritingModelPrompt | null>(null);
	const openModels = useContext(ResumeModelSettingsContext);

	useEffect(() => {
		if (!ask) return;
		const changed = (event: Event) => {
			if ((event as NimiShellEvents["nimi:slot-change"]).detail.slotId !== "main") return;
			ask.controller.abort();
			setAsk(null);
			setNotice(
				t("The writing model changed. Review your draft before sending.", "写作模型已更改。请核对草稿后再发送。"),
			);
		};
		document.addEventListener("nimi:slot-change", changed);
		return () => {
			document.removeEventListener("nimi:slot-change", changed);
			ask.controller.abort();
		};
	}, [ask]);

	const readOnlyTable = hasUnsupportedTableMarkup(summary);
	const ed = useEditor({
		extensions: richTextExtensions,
		content: toPreviewHtml(summary),
		editable: !readOnlyTable,
		editorProps: {
			attributes: { "aria-label": t("Professional summary", "职业摘要"), class: "typeset rr-prose", role: "textbox" },
		},
		onUpdate: ({ editor }) => {
			setSummary(editor.getHTML());
			setNotice("");
		},
	});

	const liveness = useRef(true);
	useEffect(() => {
		liveness.current = true;
		return () => {
			liveness.current = false;
		};
	}, []);

	const applyHint = (text: string) => {
		const p = document.createElement("p");
		p.textContent = text;
		ed?.commands.setContent(p.outerHTML);
		setSummary(p.outerHTML);
		setProposal("");
	};

	const preview = useMemo(() => {
		const items = sampleResumeData.sections.experience.items.map((item, index) =>
			index === 0 ? { ...item, position, company, period } : item,
		);
		return {
			...sampleResumeData,
			basics: { ...sampleResumeData.basics, headline },
			summary: { ...sampleResumeData.summary, content: summary },
			sections: {
				...sampleResumeData.sections,
				experience: {
					...sampleResumeData.sections.experience,
					items,
				},
			},
		};
	}, [headline, summary, position, company, period]);

	const exportPdf = async () => {
		setBusy("export");
		try {
			const blob = await createResumePdfBlob(preview);
			if (!liveness.current) return;
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = `${sampleResumeData.basics.name}.pdf`;
			a.click();
			window.setTimeout(() => URL.revokeObjectURL(url), 30000);
		} catch (cause) {
			if (liveness.current) setNotice(documentIssue(cause));
		} finally {
			if (liveness.current) setBusy("");
		}
	};

	const saveOnPc = async () => {
		setNotice("");
		const activeScope = await gateNimiRuntime(scope, {
			feature: t("Save to your PC workspace", "保存到主电脑工作区"),
			action: "storage",
		});
		if (!activeScope || !liveness.current) return;
		setNotice(
			t(
				"Sample edits stay in this browser tab and are not uploaded automatically. Choose Request connection to open a personal resume from your PC.",
				"示例修改仅保留在当前浏览器标签页，不会自动上传。点击“请求连接”即可打开主电脑上的个人简历。",
			),
		);
	};

	const reviewWritingModel = async () => {
		setBusy("model");
		setNotice("");
		try {
			const activeScope = await gateNimiRuntime(scope, {
				feature: t("Writing assistant", "写作助手"),
				action: "ai",
				slotId: "main",
			});
			if (!activeScope || !liveness.current) return;
			const resolved = await resolveWritingModelPrompt(activeScope, openModels);
			if (!liveness.current || activeScope.signal.aborted) return;
			if (resolved.notice) setNotice(resolved.notice);
			if (resolved.prompt) setAsk(resolved.prompt);
		} catch (err) {
			if (liveness.current && !scope?.signal.aborted) setNotice(documentIssue(err));
		} finally {
			if (liveness.current) setBusy("");
		}
	};

	const suggest = async () => {
		if (!ask) return;
		const signal = AbortSignal.any([ask.scope.signal, ask.controller.signal]);
		setBusy("ai");
		setNotice("");
		try {
			const suggestion = await executeSummarySuggestion(ask, headline, summary, signal);
			if (liveness.current && !signal.aborted) setProposal(suggestion);
		} catch (err) {
			if (liveness.current && !signal.aborted) setNotice(documentIssue(err));
		} finally {
			if (liveness.current) {
				setAsk(null);
				setBusy("");
			}
		}
	};

	const statusText = notice || message;

	return (
		<main className="rr-workspace">
			<header className="rr-document-heading">
				<div>
					<p>{t("Sample resume", "示例简历")}</p>
					<h1>{sampleResumeData.basics.name}</h1>
				</div>
				<div className="rr-actions">
					<button type="button" onClick={() => void exportPdf()} disabled={!!busy}>
						{t("Download PDF", "下载 PDF")}
					</button>
					<button type="button" onClick={() => void saveOnPc()} disabled={!!busy}>
						{t("Save on PC", "保存到主电脑")}
					</button>
					<button
						type="button"
						className="rr-primary"
						disabled={!!busy || pending}
						onClick={() => void onRequestConnection()}
					>
						{pending ? t("Waiting for your PC…", "等待主电脑确认…") : t("Request connection", "请求连接")}
					</button>
				</div>
			</header>
			<div className="rr-spread">
				<section className="rr-writing">
					<h2>{t("Edit resume", "编辑简历")}</h2>
					<label>
						{t("Professional headline", "职位标题")}
						<input
							value={headline}
							maxLength={1000}
							onChange={(e) => {
								setHeadline(e.target.value);
								setNotice("");
							}}
						/>
					</label>
					<label>{t("Professional summary", "职业摘要")}</label>
					<EditorContent editor={ed} />
					{initialExperience && (
						<fieldset className="rr-experience">
							<legend>{t("Latest experience", "最近经历")}</legend>
							<label>
								{t("Role", "职位")}
								<input
									value={position}
									maxLength={200}
									onChange={(e) => {
										setPosition(e.target.value);
										setNotice("");
									}}
								/>
							</label>
							<div className="rr-experience-row">
								<label>
									{t("Company", "公司")}
									<input
										value={company}
										maxLength={200}
										onChange={(e) => {
											setCompany(e.target.value);
											setNotice("");
										}}
									/>
								</label>
								<label>
									{t("Period", "时间")}
									<input
										value={period}
										maxLength={120}
										onChange={(e) => {
											setPeriod(e.target.value);
											setNotice("");
										}}
									/>
								</label>
							</div>
						</fieldset>
					)}
					{check && (
						<p className="rr-status" role="status">
							{t("Request number", "请求编号")} <strong>{check}</strong>
						</p>
					)}
					{statusText && (
						<span className="rr-status" role="status">
							{statusText}
						</span>
					)}
					<div className="rr-assistant">
						<h2>{t("Writing assistant", "写作助手")}</h2>
						<button
							type="button"
							disabled={!!busy || !!ask || readOnlyTable || (!headline.trim() && !plain(summary).trim())}
							onClick={() => void reviewWritingModel()}
						>
							{busy === "ai" ? t("Writing a suggestion…", "正在生成建议…") : t("Suggest a summary", "生成摘要建议")}
						</button>
						{ask && busy !== "ai" && (
							<div role="group">
								<p>
									{t(
										"Send only the headline and summary above to " +
											ask.label +
											". You can review the result before applying.",
										"只将上面的职位标题和摘要发送给「" + ask.label + "」。你可以先审阅建议，再决定是否采用。",
									)}
								</p>
								<div className="rr-actions">
									{openModels && (
										<button type="button" onClick={() => openModels("main")}>
											{t("Choose a writing model", "选择写作模型")}
										</button>
									)}
									<button type="button" onClick={() => setAsk(null)}>
										{t("Cancel", "取消")}
									</button>
									<button
										type="button"
										disabled={!!busy || (!headline.trim() && !plain(summary).trim())}
										onClick={() => void suggest()}
									>
										{t("Send to my model", "发送给我的模型")}
									</button>
								</div>
							</div>
						)}
						{proposal && (
							<section className="rr-proposal">
								<p>{proposal}</p>
								<button type="button" onClick={() => applyHint(proposal)}>
									{t("Use this wording", "采用这段措辞")}
								</button>
							</section>
						)}
					</div>
				</section>
				<section aria-label={t("Resume preview", "简历预览")} className="rr-preview">
					{locale && (
						<I18nProvider i18n={i18n}>
							<LazyMotion features={domAnimation}>
								<ResumePreviewClient data={preview} pageScale={0.68} showPageNumbers />
							</LazyMotion>
						</I18nProvider>
					)}
				</section>
			</div>
		</main>
	);
}

function DocumentEditor({
	initial,
	scope,
	identitySignal,
	code,
	end,
	onAccessFailure,
}: {
	initial: BrowserDocument;
	code: string;
	end: () => void;
	onAccessFailure: (cause: unknown) => void;
	scope: NimiAppScope;
	identitySignal: AbortSignal;
}) {
	const identity = identitySignal;
	const [restored] = useState(() => {
		const prior = drafts.get(identity);
		return prior?.grant === code ? prior : undefined;
	});
	const [doc, setDoc] = useState(initial);
	const [headline, setHeadline] = useState(restored?.headline ?? initial.data.basics.headline);
	const [summary, setSummary] = useState(restored?.summary ?? initial.data.summary.content);
	const [busy, setBusy] = useState("");
	const [notice, setNotice] = useState("");
	const [proposal, setProposal] = useState(restored?.proposal ?? "");

	const [ask, setAsk] = useState<WritingModelPrompt | null>(null);
	const openModels = useContext(ResumeModelSettingsContext);
	useEffect(() => {
		if (!ask) return;
		const changed = (event: Event) => {
			if ((event as NimiShellEvents["nimi:slot-change"]).detail.slotId !== "main") return;
			ask.controller.abort();
			setAsk(null);
			setNotice(
				t("The writing model changed. Review your draft before sending.", "写作模型已更改。请核对草稿后再发送。"),
			);
		};
		document.addEventListener("nimi:slot-change", changed);
		return () => {
			document.removeEventListener("nimi:slot-change", changed);
			ask.controller.abort();
		};
	}, [ask]);
	const [recent, setRecent] = useState<BrowserDocument | null>(
		restored && restored.revision !== initial.updatedAt ? initial : null,
	);
	const readOnlyTable = hasUnsupportedTableMarkup(summary);
	const ed = useEditor({
		extensions: richTextExtensions,
		content: toPreviewHtml(summary),
		editable: !readOnlyTable,
		editorProps: {
			attributes: { "aria-label": t("Professional summary", "职业摘要"), class: "typeset rr-prose", role: "textbox" },
		},
		onUpdate: ({ editor }) => {
			setSummary(editor.getHTML());
			setNotice("");
		},
	});
	const dirty = headline !== doc.data.basics.headline || summary !== doc.data.summary.content;
	useEffect(() => {
		if (dirty || proposal) drafts.set(identity, { grant: code, revision: doc.updatedAt, headline, summary, proposal });
		else drafts.delete(identity);
	}, [identity, dirty, proposal, code, doc.updatedAt, headline, summary]);
	const liveness = useRef(true);
	useEffect(() => {
		liveness.current = true;
		return () => {
			liveness.current = false;
		};
	}, []);
	const applyHint = (text: string) => {
		const p = document.createElement("p");
		p.textContent = text;
		ed?.commands.setContent(p.outerHTML);
		setSummary(p.outerHTML);
		setProposal("");
	};
	async function verifyAccess() {
		try {
			const state = await callDocument(scope, code, "resume.status");
			if (state.state !== "active" || state.grant !== code) throw new Error("RESUME_ACCESS_ENDED");
			return liveness.current;
		} catch (cause) {
			if (liveness.current) onAccessFailure(cause);
			return false;
		}
	}
	async function save() {
		setBusy("save");
		setNotice("");
		try {
			const changed: BrowserDocument = await callDocument(scope, code, "resume.save", {
				expectedUpdatedAt: doc.updatedAt,
				headline,
				summary,
			});
			if (!liveness.current) return;
			setDoc(changed);
			setNotice(t("Saved on your PC.", "已保存到主电脑。"));
		} catch (err) {
			if (!liveness.current) return;
			if (accessEnded(err) || err instanceof DocumentAccessUnavailable) return onAccessFailure(err);
			setNotice(documentIssue(err));
			if (err instanceof Error && err.message.includes("RESUME_VERSION_CONFLICT")) {
				try {
					const newer = await callDocument(scope, code, "resume.read");
					if (liveness.current) setRecent(newer);
				} catch (readError) {
					if (liveness.current) onAccessFailure(readError);
				}
			}
		} finally {
			if (liveness.current) setBusy("");
		}
	}
	async function reviewWritingModel() {
		setBusy("model");
		setNotice("");
		try {
			const activeScope = await gateNimiRuntime(scope, {
				feature: t("Writing assistant", "写作助手"),
				action: "ai",
				slotId: "main",
			});
			if (!activeScope || !liveness.current) return;
			const resolved = await resolveWritingModelPrompt(activeScope, openModels);
			if (!liveness.current || activeScope.signal.aborted) return;
			if (resolved.notice) setNotice(resolved.notice);
			if (resolved.prompt) setAsk(resolved.prompt);
		} catch (err) {
			if (liveness.current && !scope.signal.aborted) setNotice(documentIssue(err));
		} finally {
			if (liveness.current) setBusy("");
		}
	}
	async function suggest() {
		if (!ask) return;
		const signal = AbortSignal.any([scope.signal, ask.controller.signal]);
		setBusy("ai");
		setNotice("");
		try {
			if (!(await verifyAccess()) || signal.aborted) return;
			const suggestion = await executeSummarySuggestion(ask, headline, summary, signal);
			if (liveness.current && (await verifyAccess()) && !signal.aborted) setProposal(suggestion);
		} catch (err) {
			if (liveness.current && !signal.aborted) setNotice(documentIssue(err));
		} finally {
			if (liveness.current) {
				setAsk(null);
				setBusy("");
			}
		}
	}
	const preview = useMemo(
		() => ({
			...doc.data,
			basics: { ...doc.data.basics, headline },
			summary: { ...doc.data.summary, content: summary },
		}),
		[doc.data, headline, summary],
	);
	const exportPdf = async () => {
		setBusy("export");
		try {
			const blob = await createResumePdfBlob(preview);
			if (!liveness.current || !(await verifyAccess())) return;
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = doc.name + ".pdf";
			a.click();
			window.setTimeout(() => URL.revokeObjectURL(url), 30000);
		} catch (cause) {
			if (liveness.current) setNotice(documentIssue(cause));
		} finally {
			if (liveness.current) setBusy("");
		}
	};
	return (
		<main className="rr-workspace">
			<header className="rr-document-heading">
				<div>
					<p>{doc.account}</p>
					<h1>{doc.name}</h1>
				</div>
				<div className="rr-actions">
					<button type="button" onClick={() => void exportPdf()} disabled={!!busy}>
						{t("Download PDF", "下载 PDF")}
					</button>
					<button
						type="button"
						className="rr-primary"
						disabled={!!busy || !dirty || !!recent}
						onClick={() => void save()}
					>
						{t("Save on PC", "保存到主电脑")}
					</button>
				</div>
			</header>
			<div className="rr-spread">
				<section className="rr-writing">
					<h2>{t("Edit resume", "编辑简历")}</h2>
					<label>
						{t("Professional headline", "职位标题")}
						<input
							value={headline}
							maxLength={1000}
							onChange={(e) => {
								setHeadline(e.target.value);
								setNotice("");
							}}
						/>
					</label>
					<label>{t("Professional summary", "职业摘要")}</label>
					{readOnlyTable && (
						<p>
							{t(
								"This summary contains a table. Edit its formatting on the desktop.",
								"摘要包含表格，请在桌面版编辑其格式。",
							)}
						</p>
					)}
					<EditorContent editor={ed} />
					<span className="rr-status" role="status">
						{notice || (dirty ? t("Unsaved changes", "有待保存的修改") : t("Saved on your PC", "已保存到主电脑"))}
					</span>
					{recent && (
						<section>
							<p>
								{recent.data.basics.headline} · {plain(recent.data.summary.content)}
							</p>
							<button
								type="button"
								onClick={() => {
									setDoc(recent);
									setRecent(null);
									setNotice("");
								}}
							>
								{t("Keep my draft against this version", "保留我的草稿，基于此版本继续")}
							</button>
						</section>
					)}
					<div className="rr-assistant">
						<h2>{t("Writing assistant", "写作助手")}</h2>
						<button
							type="button"
							disabled={!!busy || !!ask || readOnlyTable || (!headline.trim() && !plain(summary).trim())}
							onClick={() => void reviewWritingModel()}
						>
							{busy === "ai" ? t("Writing a suggestion…", "正在生成建议…") : t("Suggest a summary", "生成摘要建议")}
						</button>
						{ask && busy !== "ai" && (
							<div role="group">
								<p>
									{t(
										"Send only the headline and summary above to " +
											ask.label +
											". You can review the result before saving.",
										"只将上面的职位标题和摘要发送给「" + ask.label + "」。你可以先审阅建议，再决定是否保存。",
									)}
								</p>
								<div className="rr-actions">
									{openModels && (
										<button type="button" onClick={() => openModels("main")}>
											{t("Choose a writing model", "选择写作模型")}
										</button>
									)}
									<button type="button" onClick={() => setAsk(null)}>
										{t("Cancel", "取消")}
									</button>
									<button
										type="button"
										disabled={!!busy || (!headline.trim() && !plain(summary).trim())}
										onClick={() => void suggest()}
									>
										{t("Send to my model", "发送给我的模型")}
									</button>
								</div>
							</div>
						)}
						{proposal && (
							<section className="rr-proposal">
								<p>{proposal}</p>
								<button type="button" onClick={() => applyHint(proposal)}>
									{t("Use this wording", "采用这段措辞")}
								</button>
							</section>
						)}
					</div>
					<button type="button" className="rr-link" onClick={end} disabled={!!busy}>
						{t("Close resume in this tab", "在此标签页关闭简历")}
					</button>
					<p>
						{t(
							"To revoke browser access, choose End browser access on your PC.",
							"要撤销授权，请在主电脑选择“结束浏览器访问”。",
						)}
					</p>
				</section>
				<section aria-label={t("Resume preview", "简历预览")} className="rr-preview">
					<ResumePreviewClient data={preview} pageScale={0.68} showPageNumbers />
				</section>
			</div>
		</main>
	);
}

export default function BrowserEditor({ scope, identitySignal, viewKey }: EditorProps) {
	const effectiveViewKey = viewKey ?? scope?.viewKey ?? null;
	const [trackedViewKey, setTrackedViewKey] = useState(effectiveViewKey);
	const [saved, setSaved] = useState(() => {
		if (effectiveViewKey) syncBusinessViewKey(effectiveViewKey);
		return sessionStorage.getItem(documentGrantKey) ?? "";
	});
	const [pending, setPending] = useState(false);
	const [check, setCheck] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [doc, setDoc] = useState<{ value: BrowserDocument; scope: NimiAppScope } | null>(null);
	const [message, setMessage] = useState("");
	const [locale, setLocale] = useState(false);
	const isLoaded = useEffectEvent((grant: string) => doc?.scope === scope && saved === grant);
	const activeIdentity = identitySignal ?? scope?.signal ?? null;
	if (effectiveViewKey && trackedViewKey && effectiveViewKey !== trackedViewKey) {
		setTrackedViewKey(effectiveViewKey);
		setSaved("");
		setDoc(null);
		setPending(false);
		setCheck("");
		setMessage("");
	} else if (effectiveViewKey && !trackedViewKey) {
		setTrackedViewKey(effectiveViewKey);
	}
	const closeResume = useCallback(() => {
		clearBusinessBinding();
		if (activeIdentity) drafts.delete(activeIdentity);
		setSaved("");
		setDoc(null);
		setPending(false);
		setCheck("");
	}, [activeIdentity]);
	function closeTab() {
		if (
			activeIdentity &&
			drafts.has(activeIdentity) &&
			!window.confirm(t("Discard unsaved changes to this resume?", "放弃对这份简历未保存的修改？"))
		)
			return;
		closeResume();
		setMessage("");
	}
	const onAccessFailure = useCallback(
		(cause: unknown) => {
			if (accessEnded(cause)) {
				const hadDraft = activeIdentity ? drafts.has(activeIdentity) : false;
				closeResume();
				setMessage(
					hadDraft
						? t(
								"Access ended. Unsaved changes were cleared from this tab.",
								"访问已结束，此标签页中未保存的修改已清除。",
							)
						: documentIssue(cause),
				);
				return;
			}
			setDoc(null);
			setPending(false);
			setCheck("");
			setMessage(documentIssue(cause));
		},
		[activeIdentity, closeResume],
	);
	useEffect(() => {
		if (effectiveViewKey) syncBusinessViewKey(effectiveViewKey);
	}, [effectiveViewKey]);
	useEffect(() => {
		const language = zh ? "zh-CN" : "en-US";
		document.documentElement.lang = language;
		void loadLocale(language).then(() => setLocale(true));
	}, []);
	useEffect(() => {
		if (!scope || (!saved && !pending)) return;
		let active = true;
		let timer: number | undefined;
		const expires = Date.now() + 120000;
		async function update() {
			if (!active || !scope) return;
			try {
				if (effectiveViewKey && syncBusinessViewKey(effectiveViewKey)) {
					closeResume();
					return;
				}
				const state = await callDocument(scope, saved, "resume.status", undefined, effectiveViewKey);
				if (!active) return;
				if (state.state === "ended") throw new Error("RESUME_ACCESS_ENDED");
				if (state.state === "pending") {
					if (Date.now() >= expires) {
						setPending(false);
						setCheck("");
						setMessage(t("The request expired. Request again.", "请求已过期，请重新发起。"));
						return;
					}
					setCheck(state.check);
					setMessage("");
					timer = window.setTimeout(() => void update(), 3000);
					return;
				}
				if (!isLoaded(state.grant)) {
					const value: BrowserDocument = await callDocument(scope, state.grant, "resume.read");
					if (!active) return;
					bindDocumentOwner(value.owner, effectiveViewKey);
					sessionStorage.setItem(documentGrantKey, state.grant);
					setSaved(state.grant);
					setDoc({ value, scope });
					setPending(false);
					setCheck("");
					setMessage("");
				}
				timer = window.setTimeout(() => void update(), 15000);
			} catch (cause) {
				if (!active || scope.signal.aborted) return;
				onAccessFailure(cause);
				if (saved && !accessEnded(cause)) timer = window.setTimeout(() => void update(), 15000);
			}
		}
		void update();
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [scope, saved, pending, attempt, viewKey, effectiveViewKey, closeResume, onAccessFailure]);

	const requestPcConnection = useCallback(async () => {
		const activeScope = await gateNimiRuntime(scope, {
			feature: t("Open a resume from your PC", "打开主电脑上的简历"),
			action: "storage",
		});
		if (!activeScope) return;
		setMessage("");
		setPending(true);
		setAttempt((n) => n + 1);
	}, [scope]);

	if (doc && doc.scope !== scope) setDoc(null);
	if (scope && doc?.scope === scope && locale && activeIdentity)
		return (
			<I18nProvider i18n={i18n}>
				<LazyMotion features={domAnimation}>
					<DocumentEditor
						initial={doc.value}
						scope={scope}
						identitySignal={activeIdentity}
						code={saved}
						end={closeTab}
						onAccessFailure={onAccessFailure}
					/>
				</LazyMotion>
			</I18nProvider>
		);
	if (!saved) {
		return (
			<SampleEditor
				scope={scope}
				locale={locale}
				pending={pending}
				check={check}
				message={message}
				onRequestConnection={requestPcConnection}
			/>
		);
	}
	return (
		<main className="rr-connect">
			<img src="/icon/light.svg" width="48" height="48" alt="" />
			<h1>{t("Open a resume from your PC", "打开主电脑上的简历")}</h1>
			<p>
				{t(
					"Your resume is hidden while we check access. Any draft stays in this tab until access ends.",
					"正在核对访问权限。简历已隐藏，草稿保留在此标签页中，直到授权结束。",
				)}
			</p>
			<button
				className="rr-primary"
				type="button"
				disabled={!scope || pending}
				onClick={() => {
					setMessage("");
					setAttempt((n) => n + 1);
				}}
			>
				{t("Check access again", "重新检查权限")}
			</button>
			{message && <p role="status">{message}</p>}
			<button type="button" className="rr-link" onClick={closeTab}>
				{t("Close resume in this tab", "在此标签页关闭简历")}
			</button>
		</main>
	);
}
