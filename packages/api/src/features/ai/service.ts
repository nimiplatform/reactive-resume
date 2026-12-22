import type { AiUsage } from "./usage";
import type { AIProvider } from "@reactive-resume/ai/types";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { ModelMessage } from "ai";
import { generateText } from "ai";
import { z } from "zod";
import {
	docxParserSystemPrompt,
	docxParserUserPrompt,
	pdfParserSystemPrompt,
	pdfParserUserPrompt,
} from "@reactive-resume/ai/prompts";
import { buildAiExtractionTemplate } from "@reactive-resume/ai/resume/extraction-template";
import { sanitizeAndParseResumeJson } from "@reactive-resume/ai/resume/sanitize";
import { aiProviderSchema } from "@reactive-resume/ai/types";
import { env } from "@reactive-resume/env/server";
import { extractDocxText } from "@reactive-resume/import/docx-text";
import { withLinkTargets } from "@reactive-resume/import/review";
import { aiDeadline } from "./generate-json";
import { readResumePdf } from "./resume-pdf";
import { resumeLanguageModel } from "./runtime";
import { recordInferenceAttempt } from "./usage";

const aiExtractionTemplate = buildAiExtractionTemplate();

function logAndRethrow(context: string, error: unknown): never {
	if (error instanceof Error) {
		console.error(context, { name: error.name });
		throw error;
	}

	console.error(context);
	throw new Error(`An unknown error occurred during ${context}.`);
}

function parseAndValidateResumeJson(resultText: string): ResumeData {
	const { data, diagnostics } = sanitizeAndParseResumeJson(resultText);

	if (diagnostics.coercions.length === 0 && diagnostics.droppedSectionItems.length === 0) return data;

	const droppedBySection = diagnostics.droppedSectionItems.reduce<Record<string, number>>((acc, item) => {
		acc[item.section] = (acc[item.section] ?? 0) + 1;
		return acc;
	}, {});

	console.info("AI resume sanitization diagnostics", {
		coercions: diagnostics.coercions.length,
		droppedBySection,
		salvageApplied: diagnostics.salvageApplied,
	});

	return data;
}

type GetModelInput = {
	provider: AIProvider;
	model: string;
	apiKey: string;
	baseURL?: string;
	usage: AiUsage;
};

const MAX_AI_FILE_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_AI_FILE_BASE64_CHARS = Math.ceil((MAX_AI_FILE_BYTES * 4) / 3) + 4;
export function getModel(input: GetModelInput, toolTimeoutMs?: number) {
	return resumeLanguageModel(
		(signal, model) => recordInferenceAttempt(input.usage, "nimi", model, signal),
		toolTimeoutMs,
	);
}

export function getAgentModel(input: GetModelInput) {
	return getModel(input, env.AI_AGENT_STEP_TIMEOUT_MS);
}

const aiCredentialsSchema = z.object({
	provider: aiProviderSchema,
	model: z.string().trim().min(1),
	apiKey: z.string().trim().min(1),
	baseURL: z.string().optional().default(""),
});

export const fileInputSchema = z.object({
	name: z.string(),
	// File bytes only: the AI SDK would download a URL here on the server.
	data: z.base64().max(MAX_AI_FILE_BASE64_CHARS, "File is too large. Maximum size is 10MB."),
});

type ParsePdfInput = z.infer<typeof aiCredentialsSchema> & {
	usage: AiUsage;
	file: z.infer<typeof fileInputSchema>;
	signal?: AbortSignal | undefined;
};

function buildResumeParsingSystemPrompt(systemPrompt: string): string {
	return `${systemPrompt}\n\nIMPORTANT: You must return ONLY raw valid JSON. Do not return markdown, do not return explanations. Just the JSON object. Use the following JSON as a template and fill in the extracted values. For arrays, you MUST use the exact key names shown in the template (e.g. use 'description' instead of 'summary', 'website' instead of 'url'):\n\n${JSON.stringify(aiExtractionTemplate, null, 2)}`;
}

function buildResumeParsingTextMessages({ userPrompt, text }: { userPrompt: string; text: string }): ModelMessage[] {
	return [
		{
			role: "user",
			content: [
				{
					type: "text",
					text: `${userPrompt}\n\nThe resume content is provided below.\n\n${text}`,
				},
			],
		},
	];
}

async function parsePdf(input: ParsePdfInput): Promise<ResumeData> {
	const model = getModel(input);

	const signal = aiDeadline(input.signal);
	const document = await readResumePdf(Uint8Array.from(Buffer.from(input.file.data, "base64")), model, signal);
	const result = await generateText({
		model,
		abortSignal: aiDeadline(input.signal),
		maxRetries: 0,
		system: buildResumeParsingSystemPrompt(pdfParserSystemPrompt),
		messages: buildResumeParsingTextMessages({ userPrompt: pdfParserUserPrompt, text: document.text }),
	}).catch((error: unknown) => logAndRethrow("Failed to generate the text with the model", error));

	return withLinkTargets(parseAndValidateResumeJson(result.text), document.links);
}

type ParseDocxInput = z.infer<typeof aiCredentialsSchema> & {
	usage: AiUsage;
	file: z.infer<typeof fileInputSchema>;
	signal?: AbortSignal | undefined;
	mediaType: "application/msword" | "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
};

/** A Word file's text, page headers and footers included (see `@reactive-resume/import/docx-text`). */
export const extractDocxTextFromBytes = extractDocxText;

function docxFileText(file: z.infer<typeof fileInputSchema>): string {
	return extractDocxText(Buffer.from(file.data, "base64"));
}

async function parseDocx(input: ParseDocxInput): Promise<ResumeData> {
	const model = getModel(input);
	let text: string;
	if (input.mediaType === "application/msword") {
		const { default: WordExtractor } = await import("word-extractor");
		const document = await new WordExtractor().extract(Buffer.from(input.file.data, "base64"));
		text = [
			document.getHeaders(),
			document.getBody(),
			document.getTextboxes(),
			document.getFootnotes(),
			document.getEndnotes(),
		]
			.filter(Boolean)
			.join("\n");
	} else {
		text = docxFileText(input.file);
	}
	const messages = buildResumeParsingTextMessages({ userPrompt: docxParserUserPrompt, text });

	const result = await generateText({
		model,
		abortSignal: aiDeadline(input.signal),
		maxRetries: 0,
		system: buildResumeParsingSystemPrompt(docxParserSystemPrompt),
		messages,
	}).catch((error: unknown) => logAndRethrow("Failed to generate the text with the model", error));

	return parseAndValidateResumeJson(result.text);
}

export const aiService = {
	parseDocx,
	parsePdf,
};
