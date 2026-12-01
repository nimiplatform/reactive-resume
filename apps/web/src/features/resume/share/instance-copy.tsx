import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import { getAccountId } from "@/libs/auth/account-scope";
import { client } from "@/libs/orpc/client";

export function InstanceCopy({ id }: { id: string }) {
	const key = "resume-publishing-origin:" + getAccountId();
	const [origin, setOrigin] = useState(() => localStorage.getItem(key) ?? "");
	const [apiKey, setApiKey] = useState("");
	const [sending, setSending] = useState(false);
	const [editor, setEditor] = useState("");
	const [error, setError] = useState("");
	return (
		<form
			className="grid gap-3 p-4"
			onSubmit={async (event) => {
				event.preventDefault();
				setError("");
				setEditor("");
				setSending(true);
				try {
					const result = await client.resume.sendToInstance({ id, origin, apiKey });
					localStorage.setItem(key, new URL(result.editUrl).origin);
					setApiKey("");
					setEditor(result.editUrl);
				} catch (cause) {
					setError(cause instanceof Error ? cause.message : String(cause));
				} finally {
					setSending(false);
				}
			}}
		>
			<h2 className="font-semibold">
				<Trans>Publish on your instance</Trans>
			</h2>
			<p>
				<Trans>
					Send a private copy of this resume, including hidden sections and contact details. Review the copy, photos,
					password and download settings on your instance before turning on its public link.
				</Trans>
			</p>
			<label>
				<Trans>Reactive Resume instance (HTTPS)</Trans>
				<input
					className="block w-full rounded border p-2"
					type="url"
					required
					value={origin}
					placeholder="https://resume.example.org"
					onChange={(e) => {
						setOrigin(e.target.value);
						setApiKey("");
						setEditor("");
					}}
					disabled={sending}
				/>
			</label>
			<label>
				<Trans>Personal API key for this instance</Trans>
				<input
					className="block w-full rounded border p-2"
					type="password"
					autoComplete="off"
					value={apiKey}
					required
					onChange={(e) => setApiKey(e.target.value)}
					disabled={sending}
				/>
			</label>
			<Button type="submit" disabled={sending || !origin || !apiKey}>
				<Trans>Send a private copy</Trans>
			</Button>
			{editor && (
				<a href={editor} target="_blank" rel="noopener noreferrer">
					<Trans>Review and publish on my instance</Trans>
				</a>
			)}
			{error && <p role="alert">{error}</p>}
		</form>
	);
}
