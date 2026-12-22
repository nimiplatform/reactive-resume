import { createNimiLocalAppAIConsumptionClient, type NimiLocalAppAIConfigClient } from "@nimiplatform/sdk/app";
import { withResumeRuntime } from "./features/ai/runtime";

/** Business tests can script model output independently of a real PC configuration. */
export function testResumeRuntime(text?: Parameters<typeof createNimiLocalAppAIConsumptionClient>[0]["text"]) {
	const controller = new AbortController();
	const state = { available: true, label: "Fixture model", loadoutRef: "test-loadout" };
	const record = { slotId: "main", revision: "1" };
	const unused = (): Promise<never> => {
		return Promise.reject(new Error("Unexpected Runtime operation in this test."));
	};
	const ai = createNimiLocalAppAIConsumptionClient({
		text: text ?? { streamTurn: unused },
		scenario: { execute: unused },
		scenarioJobs: { submit: unused, get: unused, subscribe: unused, cancel: unused },
		artifacts: { read: unused, upload: unused, uploadStream: unused },
		voiceAssets: { list: unused, delete: unused },
	});
	const aiConfig: Pick<NimiLocalAppAIConfigClient, "get" | "listOptions"> = {
		listOptions: unused,
		get() {
			if (!state.available)
				return Promise.resolve({ config: null, revision: record.revision, effectiveSelections: [] });
			return Promise.resolve({
				record: { ...record },
				records: [{ ...record }],
				config: null,
				revision: record.revision,
				effectiveSelections: [
					{
						capabilityContract: "text.generate",
						state: "ready",
						localLoadoutRevision: "1",
						reasons: [],
						resource: {
							oneofKind: "local",
							local: {
								loadoutRef: state.loadoutRef,
								label: state.label,
								capabilityContract: "text.generate",
								implementation: { implementationId: "fixture", driverId: "fixture", driverDialect: "fixture" },
								implementationSupportedFeatures: [],
								configuredFeatures: [],
								state: "ready",
								reasons: [],
							},
						},
					},
				],
			} satisfies Awaited<ReturnType<NimiLocalAppAIConfigClient["get"]>>);
		},
	};
	return {
		controller,
		record,
		state,
		run: <T>(run: () => T) => withResumeRuntime({ ai, aiConfig, signal: controller.signal }, run),
	};
}
