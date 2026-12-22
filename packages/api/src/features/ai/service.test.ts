import type { NimiLocalAppTextTurnInput } from "@nimiplatform/sdk/app";
import { expect, it, vi } from "vite-plus/test";
import { generateText, streamText, tool, ToolLoopAgent } from "ai";
import { z } from "zod";
import { testResumeRuntime } from "../../test-nimi-runtime";
import { resumeTextSelection } from "./runtime";
import { getAgentModel, getModel } from "./service";
import { createAiUsage, recordInferenceAttempt } from "./usage";

vi.mock("@reactive-resume/env/server", () => ({ env: { AI_AGENT_STEP_TIMEOUT_MS: 210_000 } }));
vi.mock("./usage", async (importOriginal) => ({
	...(await importOriginal<typeof import("./usage")>()),
	recordInferenceAttempt: vi.fn(),
}));

const settings = {
	provider: "nimi" as const,
	model: "Fixture model",
	apiKey: "",
	usage: createAiUsage("user", "assistant", { id: "server-ai:user", label: "Nimi" }),
};

it("fails closed without a protected host session", () => {
	expect(() => getModel(settings)).toThrow("Connect Reactive Resume");
});

it("passes the assistant step deadline only to turns declaring tools", async () => {
	const turns: NimiLocalAppTextTurnInput[] = [];
	async function* events(step: number) {
		if (step === 1) {
			yield {
				type: "tool-call",
				sequence: "1",
				traceId: "test",
				itemIndex: 0,
				toolCall: { id: "read-1", name: "read", arguments: {} },
			};
			yield { type: "completed", sequence: "2", traceId: "test", finishReason: "tool-calls" };
		} else {
			yield { type: "delta", sequence: "1", traceId: "test", itemIndex: 0, text: "Done" };
			yield { type: "completed", sequence: "2", traceId: "test", finishReason: "stop" };
		}
	}
	const host = testResumeRuntime({
		async streamTurn(input) {
			turns.push(input);
			return { events: events(turns.length), cancel: async () => {} };
		},
	});
	await host.run(async () => {
		await resumeTextSelection();
		const model = getAgentModel(settings);
		const tools = { read: tool({ inputSchema: z.object({}), execute: async () => "Example" }) };
		const agent = new ToolLoopAgent({ model, tools });
		const reply = await agent.stream({ prompt: "Read" });
		expect(await reply.text).toBe("Done");
		expect(await streamText({ model, prompt: "Summarize" }).text).toBe("Done");
		await generateText({ model, prompt: "Transcribe" });
		expect(await streamText({ model: getModel(settings), tools, prompt: "Write" }).text).toBe("Done");
		expect(turns.map((turn) => turn.timeoutMs)).toEqual([210_000, 210_000, undefined, undefined, undefined]);
		expect(recordInferenceAttempt).toHaveBeenCalledTimes(turns.length);
	});
});

it("requires a current configuration before exposing a language model", async () => {
	const host = testResumeRuntime();
	await host.run(async () => {
		expect(() => getModel(settings)).toThrow("Choose a text model");
		await resumeTextSelection();
		expect(getModel(settings).specificationVersion).toBe("v4");
		host.state.available = false;
		expect(await resumeTextSelection()).toBeNull();
		expect(() => getModel(settings)).toThrow("Choose a text model");
	});
});
