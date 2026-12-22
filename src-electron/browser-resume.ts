import type { NimiLocalAppIntegrationClient } from "@nimiplatform/sdk/app";
import { createHash, randomBytes, randomUUID } from "node:crypto";

export const browserProviderId = "io.github.nimiplatform.reactive-resume.document.v2";
type FetchWorkspace = (request: Request) => Promise<Response>;
type Grant = { id: string; resumeId: string; sessionId: string; accountId: string; expires: number; consumer: string };
type Pending = { check: string; expires: number };
const string = (maxLength: number) => ({ type: "string", maxLength });
const schema = (properties: Record<string, unknown>) =>
	JSON.stringify({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) });
const documentOutput = schema({
	name: string(1024),
	updatedAt: string(48),
	owner: string(64),
	account: string(255),
	data: { type: "object" },
});
const operations = [
	{
		name: "resume.status",
		displayName: "Request or check a document connection",
		description:
			"Request a two-minute confirmation on the PC or check an existing document grant. This operation cannot approve access or reveal a resume.",
		effect: "write",
		inputSchemaJson: schema({ action: { type: "string", enum: ["request", "check"] }, grant: string(36) }),
		outputSchemaJson: schema({
			state: { type: "string", enum: ["pending", "active", "ended"] },
			check: string(12),
			grant: string(36),
		}),
	},
	{
		name: "resume.read",
		displayName: "Read the resume selected on the PC",
		description: "Read only the document that its signed-in owner has selected for this verified Web App source.",
		effect: "read",
		inputSchemaJson: schema({ grant: string(36) }),
		outputSchemaJson: documentOutput,
	},
	{
		name: "resume.save",
		displayName: "Save headline and summary on the selected resume",
		description: "Save the headline and summary on the same document if the owner's saved revision still matches.",
		effect: "write",
		inputSchemaJson: schema({
			grant: string(36),
			expectedUpdatedAt: string(48),
			headline: string(1000),
			summary: string(65536),
		}),
		outputSchemaJson: documentOutput,
	},
].map((op) => ({ ...op, supportsCancel: false, retryPolicy: "none" }) as const);

export class BrowserResume {
	error = "";
	private grant: Grant | undefined;
	private pending = new Map<string, Pending>();
	constructor(
		private origin: string,
		private business: () => Promise<FetchWorkspace>,
		private cookie: () => Promise<string>,
	) {}

	private async account() {
		const cookie = await this.cookie();
		const headers = new Headers({ cookie, origin: this.origin });
		const fetch = await this.business();
		const res = await fetch(new Request(this.origin + "/api/auth/get-session?disableCookieCache=true", { headers }));
		const current = res.ok ? await res.json() : null;
		if (!current?.user?.id || !current.session?.id || current.user.isAnonymous)
			throw new Error("RESUME_ACCOUNT_REQUIRED");
		headers.set("x-account-id", current.user.id);
		return { fetch, headers, user: current.user, sessionId: current.session.id };
	}

	listRequests() {
		const now = Date.now();
		for (const [id, candidate] of this.pending) if (candidate.expires <= now) this.pending.delete(id);
		return [...this.pending.values()].map((row) => ({ check: row.check }));
	}
	async open(resumeId: unknown, check: unknown) {
		if (typeof resumeId !== "string" || !/^[a-f0-9-]{36}$/i.test(resumeId))
			throw new Error("RESUME_SELECTION_REQUIRED");
		this.listRequests();
		const request = [...this.pending].find(([, v]) => v.check === check);
		if (!request) throw new Error("RESUME_REQUEST_EXPIRED");
		const [consumer, pending] = request;
		const { fetch, headers, user, sessionId } = await this.account();
		const selected = await fetch(new Request(this.origin + "/api/openapi/resumes/" + resumeId, { headers }));
		if (!selected.ok) throw new Error("RESUME_SELECTION_UNAVAILABLE");
		if (this.pending.get(consumer) !== pending || pending.expires <= Date.now())
			throw new Error("RESUME_REQUEST_EXPIRED");
		this.grant = { id: randomUUID(), resumeId, sessionId, accountId: user.id, expires: Date.now() + 3600000, consumer };
		this.pending.delete(consumer);
		return { expires: this.grant.expires };
	}
	close() {
		this.grant = undefined;
		this.pending.clear();
	}

	private requireActive(grant: Grant, userId: string, sessionId: string) {
		if (this.grant !== grant || grant.expires <= Date.now()) throw new Error("RESUME_ACCESS_ENDED");
		if (userId !== grant.accountId || sessionId !== grant.sessionId) {
			this.close();
			throw new Error("RESUME_ACCESS_ENDED");
		}
	}

	async dispatch(consumer: string, operation: string, input: Record<string, unknown>) {
		if (!consumer) throw new Error("RESUME_ACCESS_ENDED");
		const grant = this.grant;
		const status = operation === "resume.status";
		const request = status && input.action === "request";
		const valid =
			grant && grant.expires > Date.now() && grant.consumer === consumer && (request || input.grant === grant.id);
		if (!valid) {
			if (!status) throw new Error("RESUME_ACCESS_ENDED");
			if (!request) return { state: "ended", check: "", grant: "" };
			this.listRequests();
			let pending = this.pending.get(consumer);
			if (!pending) {
				if (this.pending.size >= 8) throw new Error("RESUME_TOO_MANY_REQUESTS");
				pending = { check: randomBytes(5).toString("hex").toUpperCase(), expires: Date.now() + 120000 };
				this.pending.set(consumer, pending);
			}
			return { state: "pending", check: pending.check, grant: "" };
		}
		const save = operation === "resume.save";
		if (!save && !status && operation !== "resume.read") throw new Error("RESUME_OPERATION_UNKNOWN");
		if (
			save &&
			(typeof input.expectedUpdatedAt !== "string" ||
				!Number.isFinite(Date.parse(input.expectedUpdatedAt)) ||
				typeof input.headline !== "string" ||
				input.headline.length > 1000 ||
				typeof input.summary !== "string" ||
				input.summary.length > 65536)
		)
			throw new Error("RESUME_INVALID_EDIT");
		const { fetch, headers, user, sessionId } = await this.account();
		this.requireActive(grant, user.id, sessionId);
		if (status) return { state: "active", check: "", grant: grant.id };
		const url = this.origin + "/api/openapi/resumes/" + grant.resumeId;
		headers.set("content-type", "application/json");
		const res = await fetch(
			new Request(url, {
				headers,
				method: save ? "PATCH" : "GET",
				...(save
					? {
							body: JSON.stringify({
								expectedUpdatedAt: input.expectedUpdatedAt,
								operations: [
									{ op: "replace", path: "/basics/headline", value: input.headline },
									{ op: "replace", path: "/summary/content", value: input.summary },
								],
							}),
						}
					: {}),
			}),
		);
		if (!res.ok)
			throw new Error(
				res.status === 409 ? "RESUME_VERSION_CONFLICT" : res.status === 403 ? "RESUME_LOCKED" : "RESUME_UNAVAILABLE",
			);
		const result = await res.json();
		const current = await this.account();
		this.requireActive(grant, current.user.id, current.sessionId);
		return {
			name: result.name,
			updatedAt: result.updatedAt,
			data: result.data,
			account: current.user.name,
			owner: createHash("sha256").update(grant.sessionId).digest("hex"),
		};
	}

	async serve(api: NimiLocalAppIntegrationClient, signal: AbortSignal) {
		const { targetRef } = await api.registerProvider({
			integrationId: browserProviderId,
			displayName: "Reactive Resume · PC document access",
			skill:
				"Read the resume explicitly connected by its signed-in PC owner and save reviewed headline or summary edits with a matching revision.",
			operations,
		});
		try {
			while (!signal.aborted) {
				const batch = await api.pollProvider({ waitMs: 25000 });
				for (const call of batch.calls) {
					if (signal.aborted) return;
					let resultJson = "";
					let errorCode = "";
					try {
						if (call.targetRef !== targetRef) throw new Error("RESUME_ACCESS_ENDED");
						resultJson = JSON.stringify(
							await this.dispatch(call.consumerRef, call.operation, JSON.parse(call.inputJson)),
						);
						if (Buffer.byteLength(resultJson) > 1024 * 1024) throw new Error("RESUME_TOO_LARGE");
					} catch (cause) {
						resultJson = "";
						errorCode =
							cause instanceof Error && /^RESUME_[A-Z_]+$/.test(cause.message) ? cause.message : "RESUME_UNAVAILABLE";
					}
					if (!signal.aborted) await api.completeProvider({ callId: call.callId, resultJson, errorCode });
				}
			}
		} finally {
			this.close();
			await api.unregisterProvider({ targetRef }).catch(() => undefined);
		}
	}
}
