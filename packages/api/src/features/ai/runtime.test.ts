import { describe, expect, it } from "vite-plus/test";
import { createNimiLocalAppAIConsumptionClient, type NimiLocalAppAIConfigClient } from "@nimiplatform/sdk/app";
import { testResumeRuntime } from "../../test-nimi-runtime";
import { resumeRuntime, resumeTextSelection, withResumeRuntime } from "./runtime";

describe("Nimi resume model selection", () => {
	it("does not trust a response for a different slot", async () => {
		const test = testResumeRuntime();
		test.record.slotId = "unexpected";
		await expect(test.run(resumeTextSelection)).rejects.toMatchObject({ code: "CONFLICT" });
	});
	it("binds consent to the selected loadout even when the model label and revision match", async () => {
		const first = testResumeRuntime();
		const second = testResumeRuntime();
		second.state.loadoutRef = "another-loadout";
		const [a, b] = await Promise.all([first.run(resumeTextSelection), second.run(resumeTextSelection)]);
		expect(a?.label).toBe("Fixture model");
		expect(b?.label).toBe(a?.label);
		expect(a?.binding).not.toBe(b?.binding);
	});
	it("keeps transcription and speech strictly scoped to their own slots without falling back to main", async () => {
		const controller = new AbortController();
		const unused = (): Promise<never> => Promise.reject(new Error("Unexpected Runtime operation in this test."));
		const ai = createNimiLocalAppAIConsumptionClient({
			text: { streamTurn: unused },
			scenario: { execute: unused },
			scenarioJobs: { submit: unused, get: unused, subscribe: unused, cancel: unused },
			artifacts: { read: unused, upload: unused, uploadStream: unused },
			voiceAssets: { list: unused, delete: unused },
		});
		const makeSelection = (capabilityContract: string, label: string) => ({
			capabilityContract,
			state: "ready" as const,
			reasons: [],
			resource: {
				oneofKind: "local" as const,
				local: {
					loadoutRef: `loadout-${capabilityContract}`,
					label,
					capabilityContract,
					implementation: { implementationId: "fixture", driverId: "fixture", driverDialect: "fixture" },
					implementationSupportedFeatures: [],
					configuredFeatures: [],
					state: "ready" as const,
					reasons: [],
				},
			},
		});
		const aiConfig: Pick<NimiLocalAppAIConfigClient, "get" | "listOptions"> = {
			listOptions: unused,
			async get(query) {
				if (query?.slotId === "main") {
					return {
						record: { slotId: "main", revision: "1" },
						records: [{ slotId: "main", revision: "1" }],
						config: null,
						revision: "1",
						effectiveSelections: [
							makeSelection("text.generate", "Main text"),
							makeSelection("audio.transcribe", "Leaked main transcribe"),
							makeSelection("audio.synthesize", "Leaked main speech"),
						],
					};
				}
				return { config: null, revision: "1", effectiveSelections: [] };
			},
		};
		const selected = await withResumeRuntime({ ai, aiConfig, signal: controller.signal }, resumeTextSelection);
		expect(selected?.textReady).toBe(true);
		expect(selected?.transcribeSelection).toBeUndefined();
		expect(selected?.speechSelection).toBeUndefined();
		expect(selected?.voiceModels).toEqual({ transcription: [], speech: [] });
	});
	it("rejects a revoked request before it can use the next workspace's model", async () => {
		const test = testResumeRuntime();
		await test.run(async () => {
			const read = resumeTextSelection();
			test.controller.abort();
			await expect(read).rejects.toMatchObject({ name: "AbortError" });
			expect(() => resumeRuntime()).toThrow();
		});
		expect(() => resumeRuntime()).toThrow("Connect Reactive Resume");
	});
});
