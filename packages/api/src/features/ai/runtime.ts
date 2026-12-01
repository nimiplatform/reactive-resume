import type { NimiLocalAppAIConfigClient, NimiLocalAppAIConsumptionClient } from "@nimiplatform/sdk/app";
import { AsyncLocalStorage } from "node:async_hooks";
import { createNimiLocalAppVercelLanguageModel } from "@nimiplatform/sdk-adapter-vercel-ai";
import { ORPCError } from "@orpc/client";
import { wrapLanguageModel } from "ai";
import { readResumePdf } from "./resume-pdf";

type Runtime = {
	ai: NimiLocalAppAIConsumptionClient;
	aiConfig: Pick<NimiLocalAppAIConfigClient, "get" | "listOptions">;
	signal: AbortSignal;
	textModel?: string;
	selection?: {
		configRef: string;
		expectedRevision: string;
		expectedLocalLoadoutRef?: string;
		expectedLocalLoadoutRevision?: string;
	};
};

export class ResumeSelectionChanged extends ORPCError<"CONFLICT" | "BAD_REQUEST", undefined> {
	constructor(code: "CONFLICT" | "BAD_REQUEST", message: string) {
		super(code, { message });
	}
}

const requests = new AsyncLocalStorage<Runtime>();
export function withResumeRuntime<T>(scope: Runtime, run: () => T): T {
	return requests.run(scope, run);
}

export function resumeRuntime() {
	const scope = requests.getStore();
	if (!scope) throw new Error("Connect Reactive Resume to Nimi to use AI.");
	scope.signal.throwIfAborted();
	return scope;
}

export async function resumeTextSelection() {
	const scope = resumeRuntime();
	const snapshot = await scope.aiConfig.get({ includeRecords: true });
	scope.signal.throwIfAborted();
	delete scope.selection;
	delete scope.textModel;
	if (!snapshot.record) return null;
	const labelFor = (capability: string) => {
		const selected = snapshot.effectiveSelections.find((item) => item.capabilityContract === capability);
		if (selected?.state !== "ready" || !selected.resource) return null;
		const resource = selected.resource;
		return resource.oneofKind === "local"
			? resource.local.label
			: resource.oneofKind === "cloud"
				? resource.cloud.target.label
				: resource.external.target.displayName;
	};
	const textRoute = snapshot.effectiveSelections.find((item) => item.capabilityContract === "text.generate");
	const text = labelFor("text.generate");
	const transcription = labelFor("audio.transcribe");
	const speech = labelFor("audio.synthesize");
	if (!text && !transcription && !speech) return null;
	if (text) scope.textModel = text;
	else delete scope.textModel;
	scope.selection = {
		configRef: snapshot.record.configRef,
		expectedRevision: snapshot.record.revision,
		...(textRoute?.resource?.oneofKind === "local" && textRoute.localLoadoutRevision
			? {
					expectedLocalLoadoutRef: textRoute.resource.local.loadoutRef,
					expectedLocalLoadoutRevision: textRoute.localLoadoutRevision,
				}
			: {}),
	};
	return {
		label: text ?? snapshot.record.name,
		binding: JSON.stringify(scope.selection),
		configRef: snapshot.record.configRef,
		textReady: !!text,
		voiceModels: { transcription: transcription ? [transcription] : [], speech: speech ? [speech] : [] },
	};
}

export function resumeLanguageModel(beforeDispatch: (signal: AbortSignal, model: string) => Promise<void>) {
	const scope = resumeRuntime();
	const selectedModel = scope.textModel;
	if (!scope.selection || !selectedModel) throw new Error("Choose a text model in Nimi model settings.");
	const metered = wrapLanguageModel({
		model: createNimiLocalAppVercelLanguageModel({ ai: scope.ai, configuration: scope.selection }),
		middleware: {
			specificationVersion: "v4",
			async transformParams({ params }) {
				const signal = params.abortSignal ? AbortSignal.any([scope.signal, params.abortSignal]) : scope.signal;
				signal.throwIfAborted();
				await beforeDispatch(signal, selectedModel);
				signal.throwIfAborted();
				return { ...params, abortSignal: signal };
			},
		},
	});
	return wrapLanguageModel({
		model: metered,
		middleware: {
			specificationVersion: "v4",
			async transformParams({ params }) {
				const signal = params.abortSignal ? AbortSignal.any([scope.signal, params.abortSignal]) : scope.signal;
				const prompt: typeof params.prompt = [];
				for (const message of params.prompt) {
					if (message.role !== "user") {
						prompt.push(message);
						continue;
					}
					const content: typeof message.content = [];
					for (const part of message.content) {
						signal.throwIfAborted();
						if (part.type === "file" && part.mediaType === "application/pdf" && part.data.type === "data") {
							const bytes = typeof part.data.data === "string" ? Buffer.from(part.data.data, "base64") : part.data.data;
							const pdf = await readResumePdf(Uint8Array.from(bytes), metered, signal);
							content.push({ type: "text", text: [part.filename, pdf.text, ...pdf.links].filter(Boolean).join("\n") });
						} else if (part.type === "file" && ["audio/mp3", "audio/wave", "audio/x-wav"].includes(part.mediaType)) {
							content.push({ ...part, mediaType: part.mediaType === "audio/mp3" ? "audio/mpeg" : "audio/wav" });
						} else {
							content.push(part);
						}
					}
					prompt.push({ ...message, content });
				}
				return { ...params, prompt };
			},
		},
	});
}
