import { createNimiLocalAppAIConsumptionClient, type NimiLocalAppAIConfigClient } from "@nimiplatform/sdk/app";
import { withResumeRuntime } from "./features/ai/runtime";

/** Business tests can script model output independently of a real PC configuration. */
export function testResumeRuntime() {
	const controller = new AbortController();
	const state = { available: true, label: "Fixture model" };
	const record = { configRef: "test-record", name: "Test configuration", revision: "1", isDefault: true };
	const unused = (): Promise<never> => {
		return Promise.reject(new Error("Unexpected Runtime operation in this test."));
	};
	const ai = createNimiLocalAppAIConsumptionClient({
		text: { streamTurn: unused },
		scenario: { execute: unused },
		scenarioJobs: { submit: unused, get: unused, subscribe: unused, cancel: unused },
		artifacts: { read: unused, upload: unused },
		voiceAssets: { list: unused, delete: unused },
	});
	const aiConfig: Pick<NimiLocalAppAIConfigClient, "get" | "listOptions"> = {
		listOptions: unused,
		get() {
			if (!state.available)
				return Promise.resolve({ config: null, revision: record.revision, effectiveSelections: [] });
			return Promise.resolve({
				record: { ...record },
				config: null,
				revision: record.revision,
				effectiveSelections: [
					{
						capabilityContract: "text.generate",
						state: "ready",
						reasons: [],
						resource: {
							oneofKind: "local",
							local: {
								loadoutRef: "test-loadout",
								label: state.label,
								capabilityContract: "text.generate",
								implementation: { implementationId: "fixture", driverId: "fixture", driverDialect: "fixture" },
								implementationSupportedFeatures: [],
								configuredFeatures: [],
								textBehaviors: [],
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
