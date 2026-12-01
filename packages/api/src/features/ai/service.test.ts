import { expect, it } from "vite-plus/test";
import { testResumeRuntime } from "../../test-nimi-runtime";
import { resumeTextSelection } from "./runtime";
import { getModel } from "./service";
import { createAiUsage } from "./usage";

const settings = {
	provider: "nimi" as const,
	model: "Fixture model",
	apiKey: "",
	usage: createAiUsage("user", "assistant", { id: "server-ai:user", label: "Nimi" }),
};

it("fails closed without a protected host session", () => {
	expect(() => getModel(settings)).toThrow("Connect Reactive Resume");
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
