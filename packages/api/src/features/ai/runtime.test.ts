import { describe, expect, it } from "vite-plus/test";
import { testResumeRuntime } from "../../test-nimi-runtime";
import { resumeRuntime, resumeTextSelection } from "./runtime";

describe("Nimi resume model selection", () => {
	it("binds consent to the selected record even when both records have the same model label and revision", async () => {
		const first = testResumeRuntime();
		const second = testResumeRuntime();
		second.record.configRef = "another-record";
		const [a, b] = await Promise.all([first.run(resumeTextSelection), second.run(resumeTextSelection)]);
		expect(a?.label).toBe("Fixture model");
		expect(b?.label).toBe(a?.label);
		expect(a?.binding).not.toBe(b?.binding);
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
