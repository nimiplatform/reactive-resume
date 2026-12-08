import type { NimiAppScope } from "@nimiplatform/app-shell";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { EditorContent, useEditor } from "@tiptap/react";
import { LazyMotion, domAnimation } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { richTextExtensions } from "../components/input/rich-text-extensions";
import { toPreviewHtml, hasUnsupportedTableMarkup } from "../components/input/rich-text-markup";
import { createResumePdfBlob } from "../features/resume/export/pdf-document";
import { ResumePreviewClient } from "../features/resume/preview/preview.browser";
import { loadLocale } from "../libs/locale";
import {
	type BrowserDocument,
	callDocument,
	DocumentAccessUnavailable,
	documentIssue,
} from "./browser-document-client";
import { bindDocumentOwner, documentGrantKey } from "./business-binding";
const zh = navigator.language.startsWith("zh");
const t = (en: string, cn: string) => (zh ? cn : en);
const plain = (html: string) => new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";
type EditorProps = {
	scope: NimiAppScope | null;
	identitySignal: AbortSignal | null;
	settings: () => void;
	end: () => void;
};

type Draft = { grant: string; revision: string; headline: string; summary: string; proposal: string };
const drafts = new WeakMap<AbortSignal, Draft>();
function DocumentEditor({
	initial,
	scope,
	identitySignal,
	code,
	settings,
	end,
}: { initial: BrowserDocument; code: string } & EditorProps) {
	const identity = identitySignal;
	const [restored] = useState(() => {
		const prior = identity ? drafts.get(identity) : undefined;
		return prior?.grant === code ? prior : undefined;
	});
	const [doc, setDoc] = useState(initial);
	const [headline, setHeadline] = useState(restored?.headline ?? initial.data.basics.headline);
	const [summary, setSummary] = useState(restored?.summary ?? initial.data.summary.content);
	const [busy, setBusy] = useState("");
	const [notice, setNotice] = useState("");
	const [proposal, setProposal] = useState(restored?.proposal ?? "");

	const [ask, setAsk] = useState(false);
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
		if (!identity) return;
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
	async function save() {
		if (!scope) return;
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
			setNotice(documentIssue(err));
			if (err instanceof Error && err.message.includes("RESUME_VERSION_CONFLICT")) {
				try {
					const newer = await callDocument(scope, code, "resume.read");
					if (liveness.current) setRecent(newer);
				} catch (readError) {
					if (liveness.current) setNotice(documentIssue(readError));
				}
			}
		} finally {
			if (liveness.current) setBusy("");
		}
	}
	async function suggest() {
		if (!scope) return;
		setAsk(false);
		setBusy("ai");
		setNotice("");
		setProposal("");
		try {
			const executed = await scope.client.ai.scenario.execute(
				{
					type: "text-generate",
					messages: [
						{
							role: "system",
							text: t(
								"Write one concise professional summary using only the supplied headline and experience. Return the suggested wording only.",
								"根据给出的职位和经历改写成一句简洁的中文职业摘要，只返回建议措辞。不得虚构经历。",
							),
						},
						{ role: "user", text: JSON.stringify({ headline, summary: plain(summary) }) },
					],
				},
				{
					signal: scope.signal,
					selection: { slotId: "main" },
				},
			);
			scope.signal.throwIfAborted();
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
			if (liveness.current) setProposal(suggestion);
		} catch (err) {
			if (liveness.current) setNotice(documentIssue(err));
		} finally {
			if (liveness.current) setBusy("");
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
			if (!liveness.current) return;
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
						disabled={!scope || !!busy || !dirty || !!recent}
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
						{notice ||
							(!scope
								? t("Connection lost. Your draft stays here.", "主电脑已断开，正在保留草稿。")
								: dirty
									? t("Unsaved changes", "有待保存的修改")
									: t("Saved on your PC", "已保存到主电脑"))}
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
						<button type="button" disabled={!scope || !!busy || readOnlyTable} onClick={() => setAsk(true)}>
							{busy === "ai" ? t("Writing a suggestion…", "正在生成建议…") : t("Suggest a summary", "生成摘要建议")}
						</button>
						{ask && (
							<div role="group">
								<p>
									{t(
										"Send only the headline and summary above to the text model selected in Nimi. You can review the result before saving.",
										"只将上面的职位标题和摘要发送给 Nimi 中选定的文本模型。你可以先审阅建议，再决定是否保存。",
									)}
								</p>
								<div className="rr-actions">
									<button onClick={() => setAsk(false)}>{t("Cancel", "取消")}</button>
									<button disabled={!scope} onClick={() => void suggest()}>
										{t("Send to my model", "发送给我的模型")}
									</button>
								</div>
							</div>
						)}
						{proposal && (
							<section className="rr-proposal">
								<p>{proposal}</p>
								<button onClick={() => applyHint(proposal)}>{t("Use this wording", "采用这段措辞")}</button>
							</section>
						)}
						<button className="rr-link" type="button" disabled={!scope} onClick={settings}>
							{t("Model settings", "模型设置")}
						</button>
					</div>
					<button type="button" className="rr-link" onClick={end}>
						{t("Disconnect this document", "断开文档连接")}
					</button>
				</section>
				<section aria-label={t("Resume preview", "简历预览")} className="rr-preview">
					<ResumePreviewClient data={preview} pageScale={0.68} showPageNumbers />
				</section>
			</div>
		</main>
	);
}

export default function BrowserEditor({ scope, identitySignal, settings, end }: EditorProps) {
	const [saved, setSaved] = useState(() => sessionStorage.getItem(documentGrantKey) ?? "");
	const [pending, setPending] = useState(false);
	const [check, setCheck] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [doc, setDoc] = useState<BrowserDocument | null>(null);
	const [message, setMessage] = useState("");
	const [locale, setLocale] = useState(false);
	const loaded = useRef("");
	const onEnd = useRef(end);
	useEffect(() => {
		onEnd.current = end;
	}, [end]);
	useEffect(() => {
		void loadLocale(zh ? "zh-CN" : "en-US").then(() => setLocale(true));
	}, []);
	useEffect(() => {
		if (!scope || (!saved && !pending)) return;
		let active = true;
		let timer: number | undefined;
		const expires = Date.now() + 120000;
		const closed = () => {
			sessionStorage.removeItem(documentGrantKey);
			loaded.current = "";
			setSaved("");
			setDoc(null);
			setPending(false);
			onEnd.current();
		};
		async function update() {
			if (!active || !scope) return;
			try {
				const state = await callDocument(scope, saved, "resume.status");
				if (!active) return;
				if (state.state === "ended") {
					closed();
					return;
				}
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
				if (loaded.current !== state.grant) {
					const value: BrowserDocument = await callDocument(scope, state.grant, "resume.read");
					if (!active) return;
					bindDocumentOwner(value.owner);
					sessionStorage.setItem(documentGrantKey, state.grant);
					loaded.current = state.grant;
					setSaved(state.grant);
					setDoc(value);
					setPending(false);
					setCheck("");
					setMessage("");
				}
				timer = window.setTimeout(() => void update(), 15000);
			} catch (cause) {
				if (!active || scope.signal.aborted) return;
				setMessage(documentIssue(cause));
				if (
					(saved && cause instanceof DocumentAccessUnavailable) ||
					(cause instanceof Error && /RESUME_ACCESS_ENDED|RESUME_ACCOUNT_REQUIRED/.test(cause.message))
				) {
					closed();
					return;
				}
				setPending(false);
				setCheck("");
			}
		}
		void update();
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [scope, saved, pending, attempt]);
	const unlink = () => {
		sessionStorage.removeItem(documentGrantKey);
		setDoc(null);
		setSaved("");
		end();
	};
	if (doc && locale)
		return (
			<I18nProvider i18n={i18n}>
				<LazyMotion features={domAnimation}>
					<DocumentEditor
						initial={doc}
						scope={scope}
						identitySignal={identitySignal}
						code={saved}
						settings={settings}
						end={unlink}
					/>
				</LazyMotion>
			</I18nProvider>
		);
	return (
		<main className="rr-connect">
			<img src="/icon/light.svg" width="48" height="48" alt="" />
			<h1>{t("Open a resume from your PC", "打开主电脑上的简历")}</h1>
			<p>
				{t(
					"Request a connection, then open your resume in the desktop editor. Choose Connect a browser and confirm the matching request number.",
					"先请求连接，再在桌面编辑器打开自己的简历。选择“连接浏览器”，核对并允许同一编号的请求。",
				)}
			</p>
			{check && (
				<p role="status">
					{t("Request number", "请求编号")} <strong>{check}</strong>
				</p>
			)}
			<button
				className="rr-primary"
				type="button"
				disabled={!scope || pending}
				onClick={() => {
					setMessage("");
					setPending(true);
					setAttempt((n) => n + 1);
				}}
			>
				{pending ? t("Waiting for your PC…", "等待主电脑确认…") : t("Request connection", "请求连接")}
			</button>
			<p role="status">{message || (!scope ? t("Waiting for your PC…", "正在等待主电脑连接…") : "")}</p>
		</main>
	);
}
