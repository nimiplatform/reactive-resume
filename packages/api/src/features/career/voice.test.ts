import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ORPCError, createRouterClient } from "@orpc/server";
import { careerVoiceRouter } from "./voice";

const mocks = vi.hoisted(() => ({
	provider: vi.fn(),
	submit: vi.fn(),
	observe: vi.fn(),
	voices: vi.fn(),
	observeAudio: vi.fn(),
	readArtifact: vi.fn(),
	uploadArtifact: vi.fn(),
	record: vi.fn(),
	requireApplication: vi.fn(),
	insert: vi.fn(),
	values: vi.fn(),
}));

vi.mock("../../context", async () => {
	const { os } = await vi.importActual<typeof import("@orpc/server")>("@orpc/server");
	return { protectedProcedure: os.$context<{ user: { id: string } }>() };
});
vi.mock("../../middleware/rate-limit", () => ({
	aiVoiceRateLimit: ({ next }: { next: () => unknown }) => next(),
}));
vi.mock("@reactive-resume/db/client", () => ({ db: { insert: mocks.insert } }));
vi.mock("../ai-providers/service", () => ({
	aiProvidersService: { getRunnableById: mocks.provider, authorize: async () => {} },
}));
vi.mock("./service", () => ({ requireCareerApplication: mocks.requireApplication }));
vi.mock("../ai/runtime", () => ({
	resumeRuntime: () => ({
		signal: new AbortController().signal,
		selection: { slotId: "main", expectedRevision: "1" },
		aiConfig: { listOptions: mocks.voices },
		ai: {
			scenarioJobs: { submit: mocks.submit },
			artifacts: { read: mocks.readArtifact, uploadStream: mocks.uploadArtifact },
		},
	}),
}));
vi.mock("@nimiplatform/kit/features/generation/runtime", () => ({
	observeRuntimeSpeechTranscribe: mocks.observe,
	observeRuntimeSpeechSynthesize: mocks.observeAudio,
}));
vi.mock("../ai/usage", async (original) => ({
	...(await original<typeof import("../ai/usage")>()),
	recordInferenceAttempt: mocks.record,
}));

const client = createRouterClient(careerVoiceRouter, {
	context: { user: { id: "owner" }, locale: "zh-CN", reqHeaders: new Headers() } as never,
});
const provider = {
	transcribeSelection: { slotId: "transcribe", expectedRevision: "1" },
	speechSelection: { slotId: "speech", expectedRevision: "1" },
	id: "chosen-provider",
	provider: "nimi",
	label: "Nimi",
	voiceModels: { transcription: ["Interview transcription"], speech: [] },
	enabled: true,
	testStatus: "ready",
};
const audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 255]);
const input = () => ({
	providerId: provider.id,
	model: "Interview transcription",
	applicationId: "owned-application",
	audio: new File([audioBytes], "answer.wav", { type: "audio/wav" }),
});

beforeEach(() => {
	vi.resetAllMocks();
	mocks.provider.mockResolvedValue(provider);
	mocks.requireApplication.mockResolvedValue({ id: "owned-application" });
	mocks.insert.mockReturnValue({ values: mocks.values });
	mocks.values.mockReturnValue({ returning: async () => [{ id: "saved-transcript" }] });
	mocks.submit.mockResolvedValue({ job: { jobId: "voice-job" } });
	mocks.uploadArtifact.mockResolvedValue({
		artifactId: "uploaded-audio",
		mimeType: "audio/wav",
		sizeBytes: audioBytes.byteLength,
	});
	mocks.observe.mockResolvedValue({ ok: true, output: { text: "I led the warehouse migration." } });
});

describe("career voice transcription", () => {
	it("rejects audio over 2 MiB before resolving a provider or sending audio", async () => {
		await expect(
			client.transcribe({
				...input(),
				audio: new File([new Uint8Array(2 * 1024 * 1024 + 1)], "long.wav", { type: "audio/wav" }),
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.provider).not.toHaveBeenCalled();
		expect(mocks.submit).not.toHaveBeenCalled();
		expect(mocks.insert).not.toHaveBeenCalled();
	});

	it.each(["audio/ogg", "audio/webm", "audio/mp4"])(
		"rejects unsupported audio format %s at schema validation before recording usage",
		async (mimeType) => {
			await expect(
				client.transcribe({
					...input(),
					audio: new File([audioBytes], "answer.bin", { type: mimeType }),
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(mocks.requireApplication).not.toHaveBeenCalled();
			expect(mocks.provider).not.toHaveBeenCalled();
			expect(mocks.record).not.toHaveBeenCalled();
			expect(mocks.uploadArtifact).not.toHaveBeenCalled();
			expect(mocks.submit).not.toHaveBeenCalled();
		},
	);

	it.each([
		["audio/wav", "audio/wav"],
		["audio/x-wav", "audio/wav"],
		["audio/wave", "audio/wav"],
		["audio/mpeg", "audio/mpeg"],
		["audio/mp3", "audio/mpeg"],
		["audio/flac", "audio/flac"],
	] as const)("accepts supported audio format %s and normalizes upload MIME to %s", async (inputMime, expectedMime) => {
		mocks.uploadArtifact.mockResolvedValue({
			artifactId: "uploaded-audio",
			mimeType: expectedMime,
			sizeBytes: audioBytes.byteLength,
		});
		await expect(
			client.transcribe({
				...input(),
				audio: new File([audioBytes], "answer.audio", { type: inputMime }),
			}),
		).resolves.toEqual({
			id: "saved-transcript",
			text: "I led the warehouse migration.",
		});
		expect(mocks.uploadArtifact).toHaveBeenCalledExactlyOnceWith({
			body: audioBytes,
			signal: expect.any(AbortSignal),
			mimeType: expectedMime,
		});
	});

	it.each(["untested", "no transcription slot", "unoffered model", "substituted", "foreign application"])(
		"rejects %s context without sending audio or saving a transcript",
		async (kind) => {
			if (kind === "untested")
				mocks.provider.mockRejectedValue(
					new ORPCError("BAD_REQUEST", { message: "Test and turn on this AI provider before using it." }),
				);
			if (kind === "no transcription slot")
				mocks.provider.mockResolvedValue({ ...provider, voiceModels: { transcription: [], speech: ["speech"] } });
			if (kind === "unoffered model")
				mocks.provider.mockResolvedValue({ ...provider, voiceModels: { transcription: ["other"], speech: [] } });
			if (kind === "substituted") mocks.provider.mockResolvedValue({ ...provider, id: "server-default-provider" });
			if (kind === "foreign application") mocks.requireApplication.mockRejectedValue(new ORPCError("NOT_FOUND"));

			await expect(client.transcribe(input())).rejects.toMatchObject({
				code: kind === "foreign application" ? "NOT_FOUND" : "BAD_REQUEST",
			});
			expect(mocks.requireApplication).toHaveBeenCalledExactlyOnceWith({
				userId: "owner",
				applicationId: "owned-application",
			});
			if (kind === "foreign application") expect(mocks.provider).not.toHaveBeenCalled();
			else
				expect(mocks.provider).toHaveBeenCalledExactlyOnceWith({
					userId: "owner",
					id: provider.id,
					voice: { kind: "transcription", model: "Interview transcription" },
				});
			expect(mocks.submit).not.toHaveBeenCalled();
			expect(mocks.insert).not.toHaveBeenCalled();
		},
	);

	it("meters the selected voice operation before submitting the recording", async () => {
		await client.transcribe(input());
		expect(mocks.record.mock.invocationCallOrder[0]).toBeLessThan(Number(mocks.submit.mock.invocationCallOrder[0]));
	});

	it("keeps a silent recording available for retry without saving an empty answer", async () => {
		mocks.observe.mockResolvedValue({ ok: true, output: { text: "", transcription: { status: "no-speech" } } });
		await expect(client.transcribe(input())).rejects.toMatchObject({ code: "BAD_GATEWAY" });
		expect(mocks.insert).not.toHaveBeenCalled();
	});

	it("uses the selected audio model and persists only its owned transcript text", async () => {
		await expect(client.transcribe(input())).resolves.toEqual({
			id: "saved-transcript",
			text: "I led the warehouse migration.",
		});
		expect(mocks.uploadArtifact).toHaveBeenCalledExactlyOnceWith({
			body: audioBytes,
			signal: expect.any(AbortSignal),
			mimeType: "audio/wav",
		});
		expect(mocks.submit).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				type: "speech-transcribe",
				mimeType: "audio/wav",
				inputs: [{ role: "source", mediaKind: "audio", ref: { artifactId: "uploaded-audio" } }],
			}),
			{ selection: { slotId: "transcribe", expectedRevision: "1" } },
		);
		expect(mocks.values).toHaveBeenCalledExactlyOnceWith({
			userId: "owner",
			applicationId: "owned-application",
			original: "I led the warehouse migration.",
			edited: "I led the warehouse migration.",
			model: "Interview transcription",
			aiOperationId: expect.stringMatching(/\S/),
		});
	});

	it("returns retry guidance without exposing provider error content or saving failed audio", async () => {
		mocks.observe.mockRejectedValue(new Error("private-audio-fixture and test-only-key in provider response"));
		const response = client.transcribe(input());
		await expect(response).rejects.toMatchObject({
			code: "BAD_GATEWAY",
			message: expect.stringContaining("try again or type your answer"),
		});
		await expect(response).rejects.not.toThrow("private-audio-fixture");
		await expect(response).rejects.not.toThrow("test-only-key");
		expect(mocks.submit).toHaveBeenCalledTimes(1);
		expect(mocks.insert).not.toHaveBeenCalled();
	});
});

it("requires the captured voice slot before uploading an answer or submitting a question", async () => {
	mocks.provider.mockResolvedValueOnce({ ...provider, transcribeSelection: undefined });
	await expect(client.transcribe(input())).rejects.toMatchObject({ code: "BAD_REQUEST" });
	expect(mocks.uploadArtifact).not.toHaveBeenCalled();
	mocks.provider.mockResolvedValueOnce({
		...provider,
		speechSelection: undefined,
		voiceModels: { speech: ["Read aloud"], transcription: [] },
	});
	await expect(
		client.speak({ providerId: provider.id, model: "Read aloud", text: "Tell me about your work." }),
	).rejects.toMatchObject({ code: "BAD_REQUEST" });
	expect(mocks.submit).not.toHaveBeenCalled();
});

it("leaves the voice to the selected speech slot and reads the completed audio artifact", async () => {
	mocks.provider.mockResolvedValue({ ...provider, voiceModels: { speech: ["Read aloud"], transcription: [] } });
	mocks.observeAudio.mockResolvedValue({
		ok: true,
		output: { artifacts: [{ artifactId: "question-audio", mimeType: "audio/mpeg" }] },
	});
	mocks.readArtifact.mockResolvedValue({ bytes: Uint8Array.from([1, 2, 3]), mimeType: "audio/mpeg" });
	await expect(
		client.speak({ providerId: provider.id, model: "Read aloud", text: "请介绍你的一个项目。" }),
	).resolves.toEqual({ audio: "AQID", mediaType: "audio/mpeg" });
	expect(mocks.voices).not.toHaveBeenCalled();
	expect(mocks.submit).toHaveBeenCalledWith(expect.objectContaining({ type: "speech-synthesize", voiceRef: null }), {
		selection: { slotId: "speech", expectedRevision: "1" },
	});
	expect(mocks.readArtifact).toHaveBeenCalledExactlyOnceWith("question-audio");
});
