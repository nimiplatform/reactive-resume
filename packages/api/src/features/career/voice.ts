import type { AiUsage } from "../ai/usage";
import {
	observeRuntimeSpeechSynthesize,
	observeRuntimeSpeechTranscribe,
} from "@nimiplatform/kit/features/generation/runtime";
import { asNimiError } from "@nimiplatform/sdk";
import { createNimiLocalAppRuntimeScenarioJobClient } from "@nimiplatform/sdk/app";
import { ORPCError } from "@orpc/client";
import { and, eq, isNull, desc } from "drizzle-orm";
import { createSelectSchema } from "drizzle-zod";
import z from "zod";
import { db } from "@reactive-resume/db/client";
import { careerTranscript } from "@reactive-resume/db/schema";
import { protectedProcedure } from "../../context";
import { aiVoiceRateLimit } from "../../middleware/rate-limit";
import { aiProvidersService } from "../ai-providers/service";
import { resumeRuntime } from "../ai/runtime";
import { createAiUsage, recordInferenceAttempt } from "../ai/usage";
import { assertApplicationVersion } from "../applications/service";
import { requireCareerApplication } from "./service";

const TRANSCRIBE_UPLOAD_MIME_TYPES = {
	"audio/wav": "audio/wav",
	"audio/x-wav": "audio/wav",
	"audio/wave": "audio/wav",
	"audio/mpeg": "audio/mpeg",
	"audio/mp3": "audio/mpeg",
	"audio/flac": "audio/flac",
} as const;

type TranscribeUploadMime = keyof typeof TRANSCRIBE_UPLOAD_MIME_TYPES;
type CanonicalTranscribeUploadMime = (typeof TRANSCRIBE_UPLOAD_MIME_TYPES)[TranscribeUploadMime];

const ALLOWED_TRANSCRIBE_AUDIO_MIMES = Object.keys(TRANSCRIBE_UPLOAD_MIME_TYPES) as [
	TranscribeUploadMime,
	...TranscribeUploadMime[],
];

function transcribeUploadMimeType(mimeType: string): CanonicalTranscribeUploadMime {
	const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
	if (Object.hasOwn(TRANSCRIBE_UPLOAD_MIME_TYPES, normalized)) {
		return TRANSCRIBE_UPLOAD_MIME_TYPES[normalized as TranscribeUploadMime];
	}
	throw new Error(`Unsupported transcription audio MIME type: ${mimeType}`);
}

const procedure = protectedProcedure.use(aiVoiceRateLimit);

/** The connection for one voice job, refused unless it offers that model (see `AI_VOICE_MODELS`). */
async function voiceConnection(
	userId: string,
	id: string,
	kind: "transcription" | "speech",
	model: string,
	check?: AiUsage["check"],
) {
	const provider = await aiProvidersService.getRunnableById({ userId, id, voice: { kind, model } });
	if (provider.id !== id || !provider.voiceModels[kind].includes(model))
		throw new ORPCError("BAD_REQUEST", {
			message:
				kind === "transcription"
					? "Choose a connection that can transcribe speech."
					: "Choose a connection that can read text aloud.",
		});
	const usage = createAiUsage(userId, kind, provider, check);
	return { usage, captured: provider };
}

export const careerVoiceRouter = {
	transcripts: protectedProcedure
		.route({
			method: "GET",
			path: "/career/voice/transcripts",
			tags: ["Career"],
			operationId: "listCareerTranscripts",
			summary: "List voice answer transcripts",
			description: "Lists the transcripts of answers you recorded by voice in Career practice, newest first.",
		})
		.input(z.object({ applicationId: z.string().nullable().default(null) }))
		.output(z.array(createSelectSchema(careerTranscript)))
		.handler(async ({ context, input }) => {
			await requireCareerApplication({ userId: context.user.id, applicationId: input.applicationId });
			return db
				.select()
				.from(careerTranscript)
				.where(
					and(
						eq(careerTranscript.userId, context.user.id),
						input.applicationId
							? eq(careerTranscript.applicationId, input.applicationId)
							: isNull(careerTranscript.applicationId),
					),
				)
				.orderBy(desc(careerTranscript.createdAt))
				.limit(100);
		}),
	transcribe: procedure
		.route({
			method: "POST",
			path: "/career/voice/transcribe",
			tags: ["Career"],
			operationId: "transcribeCareerAnswer",
			summary: "Transcribe a spoken answer",
			description:
				"Transcribes an answer you recorded in Career practice with your AI provider and saves the transcript.",
		})
		.input(
			z.object({
				providerId: z.string().min(1),
				model: z.string().min(1).max(100),
				applicationId: z.string().nullable().default(null),
				audio: z
					.file()
					.max(2 * 1024 * 1024)
					.mime(ALLOWED_TRANSCRIBE_AUDIO_MIMES),
			}),
		)
		.output(z.object({ id: z.string(), text: z.string() }))
		.handler(async ({ context, input, signal }) => {
			const application = await requireCareerApplication({
				userId: context.user.id,
				applicationId: input.applicationId,
			});
			const connection = await voiceConnection(
				context.user.id,
				input.providerId,
				"transcription",
				input.model,
				async (tx) => {
					if (application) await assertApplicationVersion(tx, context.user.id, application);
				},
			);
			const audio = new Uint8Array(await input.audio.arrayBuffer());
			await aiProvidersService.authorize({ userId: context.user.id, id: connection.captured.id }, async (tx) => {
				if (application) await assertApplicationVersion(tx, context.user.id, application);
			});
			signal?.throwIfAborted();
			try {
				// Raw audio exists only for this request; no storage object or operational log contains it.
				const scope = resumeRuntime();
				const lifetime = AbortSignal.any([scope.signal, AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
				await recordInferenceAttempt(connection.usage, "nimi", input.model, lifetime);
				const uploadMime = transcribeUploadMimeType(input.audio.type);
				const uploaded = await scope.ai.artifacts.uploadStream({
					body: audio,
					mimeType: uploadMime,
					signal: lifetime,
				});
				lifetime.throwIfAborted();
				const transcribeSelection = connection.captured.transcribeSelection;
				const submitted = await scope.ai.scenarioJobs.submit(
					{
						type: "speech-transcribe",
						mimeType: uploaded.mimeType,
						language: "",
						prompt: "",
						responseFormat: "",
						inputs: [{ role: "source", mediaKind: "audio", ref: { artifactId: uploaded.artifactId } }],
					},
					...(transcribeSelection ? [{ selection: transcribeSelection }] : []),
				);
				const result = await observeRuntimeSpeechTranscribe({
					runtime: { ai: createNimiLocalAppRuntimeScenarioJobClient(scope.ai) },
					jobId: submitted.job.jobId,
					signal: lifetime,
					cancelSignal: lifetime,
					abortReason: "Interview practice ended",
				});
				if (!result.ok) throw result.error;
				lifetime.throwIfAborted();
				const text = result.output.text.slice(0, 40_000);
				if (!text.trim()) throw new Error("No speech detected.");
				const [row] = await db
					.insert(careerTranscript)
					.values({
						userId: context.user.id,
						applicationId: input.applicationId,
						original: text,
						edited: text,
						model: input.model,
						aiOperationId: connection.usage.operationId,
					})
					.returning({ id: careerTranscript.id });
				if (!row) throw new Error("Transcript was not saved.");
				return { id: row.id, text };
			} catch {
				throw new ORPCError("BAD_GATEWAY", {
					message: "Couldn't transcribe the recording. It's still on this device, so try again or type your answer.",
				});
			}
		}),
	saveTranscript: procedure
		.route({
			method: "PUT",
			path: "/career/voice/transcripts/{id}",
			tags: ["Career"],
			operationId: "editCareerTranscript",
			summary: "Edit a voice answer transcript",
			description: "Corrects the text of a saved voice answer transcript.",
		})
		.input(z.object({ id: z.string(), text: z.string().trim().min(1).max(40_000) }))
		.output(z.void())
		.handler(async ({ context, input }) => {
			const [row] = await db
				.update(careerTranscript)
				.set({ edited: input.text })
				.where(and(eq(careerTranscript.id, input.id), eq(careerTranscript.userId, context.user.id)))
				.returning({ id: careerTranscript.id });
			if (!row) throw new ORPCError("NOT_FOUND");
		}),
	deleteTranscript: protectedProcedure
		.route({
			method: "DELETE",
			path: "/career/voice/transcripts/{id}",
			tags: ["Career"],
			operationId: "deleteCareerTranscript",
			summary: "Delete a voice answer transcript",
			description: "Deletes a saved voice answer transcript.",
		})
		.input(z.object({ id: z.string() }))
		.output(z.void())
		.handler(async ({ context, input }) => {
			await db
				.delete(careerTranscript)
				.where(and(eq(careerTranscript.id, input.id), eq(careerTranscript.userId, context.user.id)));
		}),
	speak: procedure
		.route({
			method: "POST",
			path: "/career/voice/speak",
			tags: ["Career"],
			operationId: "speakCareerQuestion",
			summary: "Read a practice question aloud",
			description: "Turns a Career practice question into speech audio with your AI provider.",
		})
		.input(
			z.object({
				providerId: z.string().min(1),
				model: z.string().min(1).max(100),
				text: z.string().trim().min(1).max(2000),
			}),
		)
		.output(z.object({ audio: z.string(), mediaType: z.string() }))
		.handler(async ({ context, input, signal }) => {
			const connection = await voiceConnection(context.user.id, input.providerId, "speech", input.model);
			await aiProvidersService.authorize({ userId: context.user.id, id: connection.captured.id });
			signal?.throwIfAborted();
			let stage = "start reading this question";
			try {
				const scope = resumeRuntime();
				const lifetime = AbortSignal.any([scope.signal, AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
				const speechSelection = connection.captured.speechSelection;
				const catalog = await scope.aiConfig.listOptions({
					kind: "preset-voices",
					...(speechSelection?.slotId ? { slotId: speechSelection.slotId } : {}),
				});
				lifetime.throwIfAborted();
				if (catalog.kind !== "preset-voices")
					throw new ORPCError("BAD_GATEWAY", { message: "Nimi returned an unexpected voice catalog." });
				const language = context.locale.split("-")[0];
				const voice =
					catalog.options.find((option) => option.supportedLangs.some((tag) => tag.split("-")[0] === language)) ??
					catalog.options[0];
				await recordInferenceAttempt(connection.usage, "nimi", input.model, lifetime);
				const submitted = await scope.ai.scenarioJobs.submit(
					{
						type: "speech-synthesize",
						text: input.text,
						language: "",
						audioFormat: "",
						emotion: "",
						voiceRef: voice ? { type: "preset", id: voice.voiceId } : null,
						timingMode: "none",
						voiceRenderHints: null,
					},
					...(speechSelection ? [{ selection: speechSelection }] : []),
				);
				stage = "finish reading this question";
				const result = await observeRuntimeSpeechSynthesize({
					runtime: { ai: createNimiLocalAppRuntimeScenarioJobClient(scope.ai) },
					jobId: submitted.job.jobId,
					signal: lifetime,
					cancelSignal: lifetime,
					abortReason: "Interview practice ended",
				});
				if (!result.ok) throw result.error;
				const artifact = result.output.artifacts.find((item) => item.mimeType.startsWith("audio/"));
				if (!artifact?.artifactId)
					throw new ORPCError("BAD_GATEWAY", { message: "Nimi returned no playable audio for this question." });
				stage = "open the generated audio";
				const audio = await scope.ai.artifacts.read(artifact.artifactId);
				lifetime.throwIfAborted();
				return { audio: Buffer.from(audio.bytes).toString("base64"), mediaType: audio.mimeType };
			} catch (cause) {
				if (cause instanceof ORPCError) throw cause;
				throw new ORPCError("BAD_GATEWAY", {
					message: `Nimi could not ${stage} (${asNimiError(cause).reasonCode}). Continue with the text question.`,
				});
			}
		}),
};
