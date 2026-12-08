import { useContext, useEffect, useState } from "react";
import { DesktopShellInvokeContext } from "./desktop-bridge-context";

export function DesktopDocumentAccess({ zh, id }: { zh: boolean; id: string }) {
	const invokeDesktop = useContext(DesktopShellInvokeContext);
	const [open, setOpen] = useState(false);
	const [checks, setChecks] = useState<string[]>([]);
	const [message, setMessage] = useState("");
	useEffect(() => {
		if (!open || !invokeDesktop) return;
		const invoke = invokeDesktop;
		let live = true;
		async function list() {
			try {
				const result = await invoke<{ requests: { check: string }[]; error: string }>("resume.browser-requests", {});
				if (live) {
					setChecks(result.requests.map((r) => r.check));
					if (result.error)
						setMessage(
							zh ? "文档连接服务不可用：" + result.error : "Document connections unavailable: " + result.error,
						);
				}
			} catch {
				if (live) setMessage(zh ? "文档连接服务暂时不可用" : "Document connections are unavailable.");
			}
		}
		void list();
		const timer = window.setInterval(() => void list(), 2200);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, [open, zh, invokeDesktop]);
	if (!invokeDesktop) return null;
	const invoke = invokeDesktop;
	async function approve(check: string) {
		try {
			await invoke("resume.browser-open", { resumeId: id, check });
			setMessage(zh ? "已连接。一小时后自动结束。" : "Connected for one hour.");
			setChecks(checks.filter((x) => x !== check));
		} catch {
			setMessage(
				zh
					? "请求已过期或业务账号已改变，请重新请求。"
					: "The request expired or the desktop account changed. Request again.",
			);
		}
	}
	return (
		<div className="rr-browser-access">
			<button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
				{zh ? "连接浏览器" : "Connect a browser"}
			</button>
			{open && (
				<section aria-label={zh ? "浏览器文档权限" : "Browser document access"}>
					<h2>{zh ? "连接当前简历" : "Connect this resume"}</h2>
					<p>
						{zh
							? "在浏览器中点击“请求连接”，然后在这里核对同一编号。允许后，当前 Nimi 账号下该 Web 应用来源的已登录会话可读取这份完整简历、改职位标题和摘要，并下载 PDF。"
							: "Choose Request connection in the browser and compare its number here. Signed-in sessions of that Web App source under your Nimi account can read this entire resume, change the headline and summary, and download its PDF."}
					</p>
					{checks.map((c) => (
						<button key={c} className="rr-primary" onClick={() => void approve(c)}>
							{zh ? "允许此请求" : "Allow request"} · {c}
						</button>
					))}
					{!checks.length && !message && (
						<p role="status">{zh ? "等待浏览器请求…" : "Waiting for a browser request…"}</p>
					)}
					<button
						type="button"
						className="rr-link"
						onClick={async () => {
							await invokeDesktop("resume.browser-close", {});
							setMessage(zh ? "已结束浏览器访问" : "Browser access ended.");
							setChecks([]);
						}}
					>
						{zh ? "结束浏览器访问" : "End browser access"}
					</button>
					<span role="status">{message}</span>
				</section>
			)}
		</div>
	);
}
