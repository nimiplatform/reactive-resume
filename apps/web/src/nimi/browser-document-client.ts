import type { NimiAppScope } from "@nimiplatform/app-shell";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { bindDocumentTarget, documentTarget } from "./business-binding";

export type BrowserDocument = { name: string; updatedAt: string; account: string; owner: string; data: ResumeData };
type Edit = { expectedUpdatedAt: string; headline: string; summary: string };
const zh = navigator.language.startsWith("zh");
export class DocumentAccessUnavailable extends Error {}

export async function callDocument(
	scope: NimiAppScope,
	code: string,
	operation: "resume.read" | "resume.save" | "resume.status",
	edit?: Edit,
	stableViewKey?: string | null,
) {
	const api = scope.client.integration;
	const selected = code ? documentTarget() : undefined;
	if (code && !selected) throw new Error("RESUME_ACCESS_ENDED");
	const catalog = await api.listCatalog().catch(() => {
		throw new DocumentAccessUnavailable(zh ? "暂时无法核对主电脑的访问权限。" : "Unable to check access on your PC.");
	});
	const eligible = catalog.filter(
		(row) =>
			row.integrationId === "io.github.nimiplatform.reactive-resume.document.v2" &&
			row.available &&
			(!selected || row.targetRef === selected),
	);
	if (!eligible.length)
		throw new DocumentAccessUnavailable(
			zh
				? "请在主电脑打开并保持 Reactive Resume 桌面版运行。"
				: "Open Reactive Resume on your PC and leave it running.",
		);
	// Every editor operation depends on the same PC's document grant and read access.
	const targets = eligible.filter(
		(row) => row.permittedOperations.includes("resume.status") && row.permittedOperations.includes("resume.read"),
	);
	const [target, other] = targets;
	if (!target || other)
		throw new DocumentAccessUnavailable(
			zh
				? "请在 Nimi Home 的集成页面为此浏览器选择一个简历服务，并允许检查连接和读取简历。"
				: "In Nimi Home Integrations, allow this browser to check access and read resumes on one PC.",
		);
	if (operation === "resume.save" && !target.permittedOperations.includes(operation))
		throw new Error(zh ? "请在 Nimi Home 中允许保存简历。" : "Allow saving this resume in Nimi Home.");
	scope.signal.throwIfAborted();
	if (!code) bindDocumentTarget(target.targetRef, stableViewKey ?? scope.viewKey);
	let call = await api.invoke({
		targetRef: target.targetRef,
		operation,
		inputJson: JSON.stringify(
			operation === "resume.status" ? { grant: code, action: code ? "check" : "request" } : { grant: code, ...edit },
		),
	});
	const deadline = Date.now() + 45000;
	try {
		while (call.status === "accepted") {
			scope.signal.throwIfAborted();
			if (Date.now() > deadline)
				throw new Error(
					zh
						? "主电脑未及时确认结果。请保留此标签页，核对权限和当前版本后再试。"
						: "The PC did not confirm the result. Keep this tab open and check access and the latest version before trying again.",
				);
			await new Promise((resolve) => setTimeout(resolve, 200));
			call = await api.getCall({ callId: call.callId });
		}
		scope.signal.throwIfAborted();
		if (call.status !== "completed") throw new Error(call.errorCode || call.status);
		return JSON.parse(call.resultJson);
	} finally {
		if (call.status === "accepted") void api.cancelCall({ callId: call.callId }).catch(() => undefined);
	}
}

export function accessEnded(cause: unknown) {
	return cause instanceof Error && /RESUME_ACCESS_ENDED|RESUME_ACCOUNT_REQUIRED/.test(cause.message);
}

export function documentIssue(cause: unknown) {
	const m = cause instanceof Error ? cause.message : String(cause);
	if (accessEnded(cause))
		return zh
			? "访问已结束。请在桌面版重新选择简历并确认浏览器请求。"
			: "Access ended. Select the resume on your PC and confirm the new browser request.";
	if (m.includes("RESUME_VERSION_CONFLICT"))
		return zh
			? "这份简历已在别处更新。你的草稿仍在；重新读取最新版本并核对后再保存。"
			: "This resume changed elsewhere. Your draft is still here. Review the latest version before saving.";
	if (m.includes("RESUME_LOCKED"))
		return zh ? "这份简历已锁定，请先在桌面版解锁。" : "This resume is locked. Unlock it on the desktop before saving.";
	return m;
}
