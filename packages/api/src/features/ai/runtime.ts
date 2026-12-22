import type { NimiAIConfigSnapshot, NimiAppAIConfigSelection } from "@nimiplatform/sdk/ai";
import type { NimiLocalAppAIConfigClient, NimiLocalAppAIConsumptionClient } from "@nimiplatform/sdk/app";
import { AsyncLocalStorage } from "node:async_hooks";
import { createNimiLocalAppVercelLanguageModel } from "@nimiplatform/sdk-adapter-vercel-ai";
import { ORPCError } from "@orpc/client";
import { wrapLanguageModel } from "ai";
import { readResumePdf } from "./resume-pdf";

export const RESUME_TEXT_SLOT_ID = "main";
export const RESUME_TRANSCRIBE_SLOT_ID = "transcribe";
export const RESUME_SPEECH_SLOT_ID = "speech";

type Runtime = {
	ai: NimiLocalAppAIConsumptionClient;
	aiConfig: Pick<NimiLocalAppAIConfigClient, "get" | "listOptions">;
	signal: AbortSignal;
	textModel?: string;
	selection?: NimiAppAIConfigSelection;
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

function readCapabilitySelection(
	snapshot: NimiAIConfigSnapshot | null,
	capability: string,
	slotId: string,
): { label: string; selection: NimiAppAIConfigSelection } | null {
	if (!snapshot) return null;
	const selected = snapshot.effectiveSelections.find((item) => item.capabilityContract === capability);
	if (selected?.state !== "ready" || !selected.resource) return null;
	const resource = selected.resource;
	const label =
		resource.oneofKind === "local"
			? resource.local.label
			: resource.oneofKind === "cloud"
				? resource.cloud.target.label
				: resource.external.target.displayName;
	if (snapshot.record && snapshot.record.slotId !== slotId)
		throw new ResumeSelectionChanged("CONFLICT", "The selected model changed. Review your choice and try again.");
	const expectedRevision = snapshot.record?.revision ?? snapshot.revision;
	const selection: NimiAppAIConfigSelection = {
		slotId,
		...(expectedRevision && expectedRevision !== "0" ? { expectedRevision } : {}),
		...(resource.oneofKind === "local" && selected.localLoadoutRevision
			? {
					expectedLocalLoadoutRef: resource.local.loadoutRef,
					expectedLocalLoadoutRevision: selected.localLoadoutRevision,
				}
			: {}),
	};
	return { label, selection };
}

export async function resumeTextSelection() {
	const scope = resumeRuntime();
	const mainSnapshot = await scope.aiConfig.get({ slotId: RESUME_TEXT_SLOT_ID, includeRecords: true });
	scope.signal.throwIfAborted();
	const recordedSlots = new Set((mainSnapshot.records ?? []).map((item) => item.slotId));
	const readSlot = async (slotId: string): Promise<NimiAIConfigSnapshot | null> => {
		if (!recordedSlots.has(slotId)) return null;
		const snapshot = await scope.aiConfig.get({ slotId }).catch(() => null);
		scope.signal.throwIfAborted();
		return snapshot;
	};
	const [transcribeSnapshot, speechSnapshot] = await Promise.all([
		readSlot(RESUME_TRANSCRIBE_SLOT_ID),
		readSlot(RESUME_SPEECH_SLOT_ID),
	]);
	delete scope.selection;
	delete scope.textModel;
	const text = readCapabilitySelection(mainSnapshot, "text.generate", RESUME_TEXT_SLOT_ID);
	const transcription = readCapabilitySelection(transcribeSnapshot, "audio.transcribe", RESUME_TRANSCRIBE_SLOT_ID);
	const speech = readCapabilitySelection(speechSnapshot, "audio.synthesize", RESUME_SPEECH_SLOT_ID);
	if (!text && !transcription && !speech) return null;
	if (text) {
		scope.textModel = text.label;
		scope.selection = text.selection;
	}
	const binding = JSON.stringify({
		text: text?.selection ?? null,
		transcription: transcription?.selection ?? null,
		speech: speech?.selection ?? null,
	});
	return {
		label: text?.label ?? transcription?.label ?? speech?.label ?? (mainSnapshot.record?.slotId || RESUME_TEXT_SLOT_ID),
		binding,
		textReady: !!text,
		transcribeSelection: transcription?.selection,
		speechSelection: speech?.selection,
		voiceModels: {
			transcription: transcription ? [transcription.label] : [],
			speech: speech ? [speech.label] : [],
		},
	};
}

export function resumeLanguageModel(
	beforeDispatch: (signal: AbortSignal, model: string) => Promise<void>,
	toolTimeoutMs?: number,
) {
	const scope = resumeRuntime();
	const selectedModel = scope.textModel;
	if (!scope.selection || !selectedModel) throw new Error("Choose a text model in Nimi model settings.");
	const binding = { ai: scope.ai, selection: scope.selection };
	const toolModel =
		toolTimeoutMs === undefined
			? undefined
			: createNimiLocalAppVercelLanguageModel({ ...binding, timeoutMs: toolTimeoutMs });
	const metered = wrapLanguageModel({
		model: createNimiLocalAppVercelLanguageModel(binding),
		middleware: {
			specificationVersion: "v4",
			// Only assistant streams declaring tools qualify for longer deadlines. PDF transcription shares this model.
			wrapStream({ params, doStream }) {
				return toolModel && params.tools?.length ? toolModel.doStream(params) : doStream();
			},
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
