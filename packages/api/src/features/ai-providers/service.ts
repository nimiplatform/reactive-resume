import type { AIProvider, AiVoiceOperation } from "@reactive-resume/ai/types";
import type { DbOrTx } from "@reactive-resume/db/client";
import { ORPCError } from "@orpc/client";
import { and, eq } from "drizzle-orm";
import { aiProviderSchema } from "@reactive-resume/ai/types";
import { db } from "@reactive-resume/db/client";
import * as schema from "@reactive-resume/db/schema";
import { approvedAiProviderId, assertAiDestination } from "../ai/destination";
import { ResumeSelectionChanged, resumeTextSelection } from "../ai/runtime";
import { lockUser } from "../documents/ownership";
import { assertProviderAvailable, recipientVersion, serverProviderId } from "./identity";

type AiProviderRecord = typeof schema.aiProvider.$inferSelect;

export type AiProviderResponse = {
	managed: boolean;
	voiceModels?: { transcription: string[]; speech: string[] };
	id: string;
	label: string;
	provider: AIProvider;
	model: string;
	fastModel: string | null;
	capableModel: string | null;
	baseURL: string | null;
	enabled: boolean;
	isDefault: boolean;
	testStatus: string;
	testError: string | null;
	testErrorKind: string | null;
	apiKeyPreview: string;
	apiKeyFingerprint: string;
	recipientVersion: string;
	lastTestedAt: Date | null;
	lastUsedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
};

function toResponse(row: AiProviderRecord): AiProviderResponse {
	const provider = aiProviderSchema.parse(row.provider);

	return {
		managed: row.id === serverProviderId(row.userId),
		id: row.id,
		label: row.label,
		provider,
		model: row.model,
		fastModel: row.fastModel,
		capableModel: row.capableModel,
		baseURL: row.baseUrl,
		enabled: row.enabled,
		isDefault: row.isDefault,
		testStatus: row.testStatus,
		testError: row.testError,
		testErrorKind: row.testErrorKind ?? null,
		apiKeyPreview: row.apiKeyPreview,
		// The hash identifies the key without revealing it; the ciphertext and salt never leave the server.
		apiKeyFingerprint: row.apiKeyHash,
		recipientVersion: recipientVersion(row),
		lastTestedAt: row.lastTestedAt,
		lastUsedAt: row.lastUsedAt,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

function manageInNimi(_input: unknown): Promise<AiProviderResponse> {
	return Promise.reject(new ORPCError("FORBIDDEN", { message: "Manage your models in Nimi model settings." }));
}

/** A persisted reference keeps Assistant thread foreign keys valid; server credentials stay in the environment. */
async function serverProvider(userId: string, reader: DbOrTx = db) {
	const selection = await resumeTextSelection();
	if (!selection) return null;
	const values = {
		userId,
		label: "Nimi",
		provider: "nimi",
		model: selection.label,
		fastModel: null,
		capableModel: null,
		baseUrl: null,
		enabled: true,
		isDefault: true,
		testStatus: selection.textReady ? "ready" : "voice-only",
		encryptedApiKey: "",
		apiKeySalt: "",
		apiKeyHash: "",
		apiKeyPreview: "",
	};
	const [row] = await reader
		.insert(schema.aiProvider)
		.values({ id: serverProviderId(userId), ...values })
		.onConflictDoUpdate({ target: schema.aiProvider.id, set: values })
		.returning();
	if (!row) throw new Error("SERVER_AI_PROVIDER_UNAVAILABLE");
	// Bind the consent prompt to the revision that this request captured.
	return {
		...toResponse(row),
		voiceModels: selection.voiceModels,
		transcribeSelection: selection.transcribeSelection,
		speechSelection: selection.speechSelection,
		recipientVersion: recipientVersion(row, selection.binding),
		apiKey: "",
		baseURL: values.baseUrl ?? "",
	};
}

export const aiProvidersService = {
	/** Final short authorization: domain checks first, captured recipient availability last; no locks during HTTP. */
	authorize: async (input: { userId: string; id: string }, check?: (reader: DbOrTx) => Promise<void>) => {
		await db.transaction(async (tx) => {
			await lockUser(tx, input.userId);
			await check?.(tx);
			await aiProvidersService.assertAvailable(input, tx);
		});
	},
	list: async (input: { userId: string }) => {
		const current = await serverProvider(input.userId);
		if (!current) return [];
		const {
			apiKey: _apiKey,
			transcribeSelection: _transcribeSelection,
			speechSelection: _speechSelection,
			...response
		} = current;
		return [response];
	},
	assertAvailable: assertProviderAvailable,
	getRunnableById: async (input: { id: string; userId: string; voice?: AiVoiceOperation }, reader: DbOrTx = db) => {
		if (input.id !== serverProviderId(input.userId)) throw new ORPCError("NOT_FOUND");
		const current = await serverProvider(input.userId, reader);
		if (!current) throw new ResumeSelectionChanged("BAD_REQUEST", "Choose a model in Nimi model settings.");
		if (!input.voice && current.testStatus !== "ready")
			throw new ResumeSelectionChanged("BAD_REQUEST", "Choose a writing model in Nimi.");
		assertAiDestination(current, input.voice);
		return current;
	},
	getDefaultRunnable: async (input: { userId: string }) => {
		const approved = approvedAiProviderId();
		if (approved) return aiProvidersService.getRunnableById({ ...input, id: approved });
		const current = await serverProvider(input.userId);
		if (current?.testStatus !== "ready") return null;
		assertAiDestination(current);
		return current;
	},

	create: manageInNimi,
	update: manageInNimi,
	delete: async (input: { id: string; userId: string }) => {
		await manageInNimi(input);
	},
	test: manageInNimi,
	setDefault: manageInNimi,
	markUsed: async (input: { id: string; userId: string }) => {
		await db
			.update(schema.aiProvider)
			.set({ lastUsedAt: new Date() })
			.where(and(eq(schema.aiProvider.id, input.id), eq(schema.aiProvider.userId, input.userId)));
	},
};
