import type { NimiLocalAppIntegrationClient } from "@nimiplatform/sdk/app";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { BrowserResume } from "../../src-electron/browser-resume";

const documentId = "cccccccc-cccc-4ccc-accc-cccccccccccc";
const revision = "2026-12-03T04:00:00.000Z";
const account = { name: "Example", id: "test-account", isAnonymous: false };
function workspace(onRequest?: (request: Request) => void) {
	let sessionId = "synthetic-session";
	const requests: Request[] = [];
	const business = async (request: Request) => {
		requests.push(request.clone());
		onRequest?.(request);
		if (new URL(request.url).pathname === "/api/auth/get-session")
			return Response.json({ user: account, session: { id: sessionId } });
		if (new URL(request.url).pathname !== "/api/openapi/resumes/" + documentId || !request.headers.get("cookie"))
			return new Response(null, { status: 403 });
		if (request.method === "PATCH") {
			const input = await request.json();
			if (input.expectedUpdatedAt !== revision) return new Response(null, { status: 409 });
		}
		return Response.json({ name: "Sample", updatedAt: revision, data: { basics: { headline: "Design" } } });
	};
	const provider = new BrowserResume(
		"http://127.0.0.1:6093",
		async () => business,
		async () => "session=local-only",
	);
	async function approve() {
		const requested = await provider.dispatch("web-subject", "resume.status", { action: "request", grant: "" });
		if (!("check" in requested)) throw new Error("Expected a pending request");
		await provider.open(documentId, requested.check);
		const active = await provider.dispatch("web-subject", "resume.status", { action: "request", grant: "" });
		if (!("grant" in active) || typeof active.grant !== "string") throw new Error("Missing grant");
		return active.grant;
	}
	return {
		provider,
		approve,
		requests,
		changeBusinessSession: () => {
			sessionId = "new-synthetic-session";
		},
	};
}
afterEach(() => vi.useRealTimers());
it("needs an explicit PC document selection, scopes it to the verified source and keeps session credentials on the PC", async () => {
	const { provider, approve, requests } = workspace();
	await expect(provider.dispatch("web-subject", "resume.read", { grant: "unselected" })).rejects.toThrow(
		"RESUME_ACCESS_ENDED",
	);
	await expect(provider.open(documentId, "not a request")).rejects.toThrow("RESUME_REQUEST_EXPIRED");
	const grant = await approve();
	await expect(provider.dispatch("other-source", "resume.read", { grant })).rejects.toThrow("RESUME_ACCESS_ENDED");
	const value = await provider.dispatch("web-subject", "resume.read", { grant });
	expect(value).toMatchObject({ name: "Sample", account: "Example" });
	expect(JSON.stringify(value)).not.toContain("synthetic-session");
	expect(requests.at(-1)?.headers.get("x-account-id")).toBe("test-account");
});
it("sends just the allowed changes to the originally selected document, with an obligatory revision", async () => {
	const { provider, approve, requests } = workspace();
	const grant = await approve();
	const edit = { grant, headline: "Updated", summary: "<p>Draft</p>", id: "other-document", isPublic: true };
	await expect(provider.dispatch("web-subject", "resume.save", edit)).rejects.toThrow("RESUME_INVALID_EDIT");
	await expect(
		provider.dispatch("web-subject", "resume.save", { ...edit, expectedUpdatedAt: "2025-01-01T00:00:00Z" }),
	).rejects.toThrow("RESUME_VERSION_CONFLICT");
	await provider.dispatch("web-subject", "resume.save", { ...edit, expectedUpdatedAt: revision });
	const last = requests.at(-1);
	if (!last) throw new Error("Expected a document patch");
	expect(new URL(last.url).pathname).toBe("/api/openapi/resumes/" + documentId);
	expect(await last.json()).toEqual({
		expectedUpdatedAt: revision,
		operations: [
			{ op: "replace", path: "/basics/headline", value: "Updated" },
			{ op: "replace", path: "/summary/content", value: "<p>Draft</p>" },
		],
	});
});
it("invalidates access after business-session changes, manual revocation or expiry", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const { provider, approve, changeBusinessSession } = workspace();
	let grant = await approve();
	changeBusinessSession();
	await expect(provider.dispatch("web-subject", "resume.read", { grant })).rejects.toThrow("RESUME_ACCESS_ENDED");
	grant = await approve();
	provider.close();
	await expect(provider.dispatch("web-subject", "resume.save", { grant })).rejects.toThrow("RESUME_ACCESS_ENDED");
	grant = await approve();
	vi.setSystemTime(Date.now() + 3600001);
	expect(await provider.dispatch("web-subject", "resume.status", { action: "check", grant })).toMatchObject({
		state: "ended",
	});
});

it("does not start a save when the grant expires during the account check", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	let expire = false;
	const { provider, approve, requests } = workspace((request) => {
		if (expire && new URL(request.url).pathname === "/api/auth/get-session") vi.setSystemTime(Date.now() + 3_600_000);
	});
	const grant = await approve();
	expire = true;
	await expect(
		provider.dispatch("web-subject", "resume.save", {
			grant,
			expectedUpdatedAt: revision,
			headline: "Edit",
			summary: "",
		}),
	).rejects.toThrow("RESUME_ACCESS_ENDED");
	expect(requests.some((request) => request.method === "PATCH")).toBe(false);
});

it("withholds a response if the grant expires while the selected document loads", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	let expire = false;
	const { provider, approve } = workspace((request) => {
		if (expire && new URL(request.url).pathname.endsWith(documentId)) vi.setSystemTime(Date.now() + 3_600_000);
	});
	const grant = await approve();
	expire = true;
	await expect(provider.dispatch("web-subject", "resume.read", { grant })).rejects.toThrow("RESUME_ACCESS_ENDED");
});

it("rejects an operation delivered to another registration without opening a document request", async () => {
	const { provider, requests } = workspace();
	const controller = new AbortController();
	const complete = vi.fn(() => controller.abort());
	await provider.serve(
		{
			registerProvider: async () => ({ targetRef: "active" }),
			pollProvider: async () => ({
				calls: [
					{
						callId: "call",
						targetRef: "other",
						consumerRef: "web-subject",
						operation: "resume.status",
						inputJson: JSON.stringify({ action: "request", grant: "" }),
					},
				],
			}),
			completeProvider: complete,
			unregisterProvider: async () => {},
		} as unknown as NimiLocalAppIntegrationClient,
		controller.signal,
	);
	expect(complete).toHaveBeenCalledWith({ callId: "call", resultJson: "", errorCode: "RESUME_ACCESS_ENDED" });
	expect(requests).toHaveLength(0);
});
