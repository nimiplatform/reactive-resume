import type { NimiAppScope, NimiShellElement } from "@nimiplatform/app-shell";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import BrowserEditor from "./browser-editor";
import { clearBusinessBinding, documentGrantKey } from "./business-binding";

const createResumePdfBlobMock = vi.fn(async (_data?: unknown) => new Blob());
const previewPropsSpy = vi.fn();

vi.mock("../libs/locale", () => ({ loadLocale: async () => {} }));
vi.mock("../features/resume/export/pdf-document", () => ({
	createResumePdfBlob: (data: unknown) => createResumePdfBlobMock(data),
}));
vi.mock("../features/resume/preview/preview.browser", () => ({
	ResumePreviewClient: (props: unknown) => {
		previewPropsSpy(props);
		return null;
	},
}));
vi.mock("../components/input/rich-text-extensions", () => ({ richTextExtensions: [] }));
vi.mock("@tiptap/react", () => ({ useEditor: () => null, EditorContent: () => null }));

afterEach(() => {
	cleanup();
	clearBusinessBinding();
	createResumePdfBlobMock.mockClear();
	previewPropsSpy.mockClear();
	document.querySelectorAll("nimi-shell").forEach((el) => el.remove());
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function editor() {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const identitySignal = new AbortController().signal;
	const target = {
		targetRef: "primary",
		integrationId: "io.github.nimiplatform.reactive-resume.document.v2",
		available: true,
		permittedOperations: ["resume.status", "resume.read", "resume.save"],
	};
	const catalog = [target];
	const status = { state: "active", grant: "sample" };
	const resume = {
		owner: "editor",
		account: "Example",
		name: "Sample resume",
		updatedAt: "2026-01-01",
		data: { basics: { headline: "Designer" }, summary: { content: "" } },
	};
	const accepted = { status: "accepted", callId: "delayed", resultJson: "" };
	const integration = {
		listCatalog: async () => catalog,
		invoke: vi.fn(async ({ operation }: { operation: string }) => ({
			status: "completed",
			callId: "immediate",
			resultJson: JSON.stringify(operation === "resume.status" ? status : resume),
		})),
		getCall: async () => accepted,
		cancelCall: vi.fn(async () => {}),
	};
	const execute = vi.fn();
	const scope = {
		viewKey: "browser",
		signal: identitySignal,
		client: {
			integration,
			ai: { scenario: { execute } },
			aiConfig: {
				get: async ({ slotId }: { slotId: string }) => {
					expect(slotId).toBe("main");
					return {
						revision: "4",
						effectiveSelections: [
							{
								capabilityContract: "text.generate",
								state: "ready",
								resource: { oneofKind: "local", local: { label: "Writing model", loadoutRef: "selected" } },
								localLoadoutRevision: "3",
							},
						],
					};
				},
			},
		},
	} as unknown as NimiAppScope;
	const view = render(<BrowserEditor scope={scope} identitySignal={identitySignal} />);
	fireEvent.click(screen.getByRole("button", { name: "Request connection" }));
	return { scope, identitySignal, target, catalog, integration, accepted, status, view, execute };
}

it("closes only the current document, protects a dirty draft, and can reopen a valid grant", async () => {
	const { identitySignal } = editor();
	const headline = await screen.findByDisplayValue("Designer");
	fireEvent.change(headline, { target: { value: "Draft" } });
	const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
	vi.stubGlobal("confirm", confirm);
	const close = screen.getByRole("button", { name: "Close resume in this tab" });
	fireEvent.click(close);
	expect(confirm).toHaveBeenCalledTimes(1);
	expect(screen.getByDisplayValue("Draft")).toBe(headline);
	fireEvent.click(close);
	await waitFor(() => expect(sessionStorage.getItem(documentGrantKey)).toBeNull());
	expect(identitySignal.aborted).toBe(false);
	fireEvent.click(screen.getByRole("button", { name: "Request connection" }));
	expect(await screen.findByDisplayValue("Designer")).toBeTruthy();
	expect(screen.queryByDisplayValue("Draft")).toBeNull();
});

async function advance(milliseconds: number) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(milliseconds);
	});
}

it.each(["read removed", "offline", "timeout"])(
	"hides unverified content and restores only the same draft after %s",
	async (issue) => {
		vi.useFakeTimers();
		const { target, catalog, integration, accepted } = editor();
		await advance(0);
		fireEvent.change(screen.getByDisplayValue("Designer"), { target: { value: "Draft" } });
		if (issue === "read removed") {
			target.permittedOperations = ["resume.status", "resume.save"];
			catalog.push({ ...target, targetRef: "another", permittedOperations: ["resume.read"] });
		}
		if (issue === "offline") target.available = false;
		if (issue === "timeout") integration.invoke.mockResolvedValueOnce(accepted);
		await advance(issue === "timeout" ? 61_000 : 15_000);
		expect(screen.queryByDisplayValue("Draft")).toBeNull();
		expect(screen.queryByRole("button", { name: "Download PDF" })).toBeNull();
		expect(sessionStorage.getItem(documentGrantKey)).toBe("sample");
		if (issue === "timeout") expect(integration.cancelCall).toHaveBeenCalledWith({ callId: "delayed" });
		target.available = true;
		target.permittedOperations = ["resume.status", "resume.read", "resume.save"];
		await advance(15_000);
		expect(screen.getByDisplayValue("Draft")).toBeTruthy();
	},
);

it("keeps the draft but requests fresh consent after the writing model changes", async () => {
	vi.useFakeTimers();
	const { execute } = editor();
	await advance(0);
	fireEvent.change(screen.getByDisplayValue("Designer"), { target: { value: "Draft" } });
	fireEvent.click(screen.getByRole("button", { name: "Suggest a summary" }));
	await advance(0);
	const changed = (slotId: string) => fireEvent(document, new CustomEvent("nimi:slot-change", { detail: { slotId } }));
	changed("speech");
	expect(screen.getByRole("button", { name: "Send to my model" })).toBeTruthy();
	changed("main");
	expect(screen.queryByRole("button", { name: "Send to my model" })).toBeNull();
	expect(screen.getByDisplayValue("Draft")).toBeTruthy();
	expect(execute).not.toHaveBeenCalled();
});

it("does not send a confirmed draft to a replacement model during a delayed access check", async () => {
	vi.useFakeTimers();
	const { integration, execute, status } = editor();
	await advance(0);
	fireEvent.change(screen.getByDisplayValue("Designer"), { target: { value: "Draft" } });
	fireEvent.click(screen.getByRole("button", { name: "Suggest a summary" }));
	await advance(0);
	let finishCheck!: () => void;
	const gate = new Promise<void>((resolve) => {
		finishCheck = resolve;
	});
	integration.invoke.mockImplementationOnce(async () => {
		await gate;
		return { status: "completed", callId: "deferred", resultJson: JSON.stringify(status) };
	});
	fireEvent.click(screen.getByRole("button", { name: "Send to my model" }));
	await advance(0);
	fireEvent(document, new CustomEvent("nimi:slot-change", { detail: { slotId: "main" } }));
	finishCheck();
	await advance(0);
	expect(execute).not.toHaveBeenCalled();
	expect(screen.getByDisplayValue("Draft")).toBeTruthy();
	expect(screen.queryByRole("button", { name: "Send to my model" })).toBeNull();
});

it.each(["active", "ended", "offline"])("rechecks access when a delayed suggestion arrives (%s)", async (state) => {
	vi.useFakeTimers();
	const { execute, status, target } = editor();
	await advance(0);
	let finish!: () => void;
	const pending = new Promise<void>((resolve) => {
		finish = resolve;
	});
	execute.mockImplementationOnce(async () => {
		await pending;
		return { output: { type: "text-generate", finishReason: "stop", items: [{ type: "text", text: "New summary" }] } };
	});
	fireEvent.change(screen.getByDisplayValue("Designer"), { target: { value: "Draft" } });
	fireEvent.click(screen.getByRole("button", { name: "Suggest a summary" }));
	await advance(0);
	fireEvent.click(screen.getByRole("button", { name: "Send to my model" }));
	await advance(0);
	expect(execute).toHaveBeenCalledTimes(1);
	expect(execute.mock.calls[0]?.[1].selection).toEqual({
		slotId: "main",
		expectedRevision: "4",
		expectedLocalLoadoutRef: "selected",
		expectedLocalLoadoutRevision: "3",
	});
	if (state === "ended") status.state = "ended";
	if (state === "offline") target.available = false;
	finish();
	await advance(0);
	if (state === "active") {
		expect(screen.getByText("New summary")).toBeTruthy();
		return;
	}
	expect(screen.queryByText("New summary")).toBeNull();
	expect(screen.queryByDisplayValue("Draft")).toBeNull();
	if (state === "ended") {
		expect(sessionStorage.getItem(documentGrantKey)).toBeNull();
	} else {
		target.available = true;
		await advance(15_000);
		expect(screen.getByDisplayValue("Draft")).toBeTruthy();
		expect(screen.queryByText("New summary")).toBeNull();
	}
});

it.each(["Save on PC", "Download PDF"])("rechecks read permission before %s", async (action) => {
	const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
	const { target, integration } = editor();
	fireEvent.change(await screen.findByDisplayValue("Designer"), { target: { value: "Draft" } });
	target.permittedOperations = ["resume.status", "resume.save"];
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: action }));
	});
	expect(integration.invoke).not.toHaveBeenCalledWith(expect.objectContaining({ operation: "resume.save" }));
	expect(click).not.toHaveBeenCalled();
	expect(screen.queryByDisplayValue("Draft")).toBeNull();
});

it("hides the draft when saving cannot verify current access and never replays the write", async () => {
	const { integration } = editor();
	fireEvent.change(await screen.findByDisplayValue("Designer"), { target: { value: "Draft" } });
	vi.spyOn(integration, "listCatalog").mockRejectedValueOnce(new Error("offline"));
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Save on PC" }));
	});
	expect(screen.queryByDisplayValue("Draft")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Check access again" }));
	expect(await screen.findByDisplayValue("Draft")).toBeTruthy();
	expect(integration.invoke).not.toHaveBeenCalledWith(expect.objectContaining({ operation: "resume.save" }));
});

it("does not save through a different PC when the selected PC grants only read access", async () => {
	const { target, catalog, integration } = editor();
	fireEvent.change(await screen.findByDisplayValue("Designer"), { target: { value: "Draft" } });
	target.permittedOperations = ["resume.status", "resume.read"];
	catalog.push({ ...target, targetRef: "another", permittedOperations: ["resume.save"] });
	fireEvent.click(screen.getByRole("button", { name: "Save on PC" }));
	expect(await screen.findByText(/Allow saving/)).toBeTruthy();
	expect(integration.invoke).not.toHaveBeenCalledWith(expect.objectContaining({ operation: "resume.save" }));
	expect(screen.getByDisplayValue("Draft")).toBeTruthy();
});

it.each(["save", "check"])("never sends a draft or its grant to a replacement PC during %s", async (action) => {
	vi.useFakeTimers();
	const { target, catalog, integration } = editor();
	await advance(0);
	fireEvent.change(screen.getByDisplayValue("Designer"), { target: { value: "Draft" } });
	integration.invoke.mockClear();
	catalog.push({ ...target, targetRef: "replacement" });
	target.available = false;
	if (action === "save") {
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Save on PC" }));
		});
	} else {
		await advance(15_000);
	}
	expect(integration.invoke).not.toHaveBeenCalled();
	expect(screen.queryByDisplayValue("Draft")).toBeNull();
	target.available = true;
	await advance(15_000);
	expect(screen.getByDisplayValue("Draft")).toBeTruthy();
});

it("requires confirmation before discarding a hidden draft to connect to another PC", async () => {
	const { view, identitySignal } = editor();
	fireEvent.change(await screen.findByDisplayValue("Designer"), { target: { value: "Draft" } });
	view.rerender(<BrowserEditor scope={null} identitySignal={identitySignal} />);
	const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
	vi.stubGlobal("confirm", confirm);
	const close = screen.getByRole("button", { name: "Close resume in this tab" });
	fireEvent.click(close);
	expect(sessionStorage.getItem(documentGrantKey)).toBe("sample");
	fireEvent.click(close);
	expect(confirm).toHaveBeenCalledTimes(2);
	expect(sessionStorage.getItem(documentGrantKey)).toBeNull();
	expect(screen.getByRole("button", { name: "Request connection" })).toBeTruthy();
});

it("hides a disconnected editor until its grant is verified and reports an ended grant", async () => {
	const { scope, identitySignal, view, status } = editor();
	fireEvent.change(await screen.findByDisplayValue("Designer"), { target: { value: "Draft" } });
	view.rerender(<BrowserEditor scope={null} identitySignal={identitySignal} />);
	expect(screen.queryByDisplayValue("Draft")).toBeNull();
	status.state = "ended";
	view.rerender(<BrowserEditor scope={scope} identitySignal={identitySignal} />);
	await waitFor(() => expect(sessionStorage.getItem(documentGrantKey)).toBeNull());
	expect(screen.getByText(/Access ended/)).toBeTruthy();
	expect(screen.queryByDisplayValue("Draft")).toBeNull();
});

it("lets guests edit the sample resume, update live preview style fidelity, and export PDF with zero Nimi banners", async () => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
	render(<BrowserEditor scope={null} identitySignal={null} viewKey={null} />);

	const headline = screen.getByDisplayValue("Game Developer | Unity & Unreal Engine Specialist");
	const role = screen.getByDisplayValue("Senior Game Developer");
	const company = screen.getByDisplayValue("Cascade Studios");
	expect(screen.queryAllByRole("status")).toHaveLength(0);

	fireEvent.change(headline, { target: { value: "Principal Gameplay Engineer" } });
	fireEvent.change(role, { target: { value: "Lead Gameplay Engineer" } });
	fireEvent.change(company, { target: { value: "Northwind Interactive" } });

	await waitFor(() => {
		const latest = previewPropsSpy.mock.calls.at(-1)?.[0] as
			| {
					data: {
						basics: { headline: string };
						sections: { experience: { items: Array<{ position: string; company: string }> } };
						metadata: { template: string };
					};
			  }
			| undefined;
		expect(latest?.data.basics.headline).toBe("Principal Gameplay Engineer");
		expect(latest?.data.sections.experience.items[0]?.position).toBe("Lead Gameplay Engineer");
		expect(latest?.data.sections.experience.items[0]?.company).toBe("Northwind Interactive");
		expect(latest?.data.metadata.template).toBe("azurill");
	});

	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
	});
	expect(createResumePdfBlobMock).toHaveBeenCalledTimes(1);
	expect(click).toHaveBeenCalledTimes(1);
});

it("gates guest Save on PC, Request connection, and AI rewrite on Nimi connection without auto-uploading sample edits", async () => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const requireRuntime = vi.fn<NimiShellElement["requireRuntime"]>(() => ({
		ok: false as const,
		reason: "signed-out" as const,
		reasonCode: "NIMI_CONNECTION_REQUIRED" as const,
		prompted: true,
	}));
	const fakeShell = document.createElement("nimi-shell") as unknown as HTMLElement & {
		ready: boolean;
		requireRuntime: NimiShellElement["requireRuntime"];
	};
	fakeShell.ready = true;
	fakeShell.requireRuntime = requireRuntime;
	document.body.appendChild(fakeShell);

	const view = render(<BrowserEditor scope={null} identitySignal={null} viewKey={null} />);
	const headline = screen.getByDisplayValue("Game Developer | Unity & Unreal Engine Specialist");
	fireEvent.change(headline, { target: { value: "Guest local edit" } });

	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Save on PC" }));
	});
	expect(requireRuntime).toHaveBeenLastCalledWith(expect.objectContaining({ action: "storage" }));
	expect(screen.getByDisplayValue("Guest local edit")).toBeTruthy();
	expect(screen.queryAllByRole("status")).toHaveLength(0);

	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Suggest a summary" }));
	});
	expect(requireRuntime).toHaveBeenLastCalledWith(expect.objectContaining({ action: "ai", slotId: "main" }));
	expect(screen.getByDisplayValue("Guest local edit")).toBeTruthy();
	expect(screen.queryAllByRole("status")).toHaveLength(0);

	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Request connection" }));
	});
	expect(requireRuntime).toHaveBeenLastCalledWith(expect.objectContaining({ action: "storage" }));
	expect(screen.getByDisplayValue("Guest local edit")).toBeTruthy();

	const invoke = vi.fn();
	const connectedScope = {
		viewKey: "acct-1",
		signal: new AbortController().signal,
		client: { integration: { invoke, listCatalog: vi.fn() } },
	} as unknown as NimiAppScope;
	fakeShell.requireRuntime = vi.fn<NimiShellElement["requireRuntime"]>(() => ({
		ok: true as const,
		scope: connectedScope,
	}));
	view.rerender(<BrowserEditor scope={connectedScope} identitySignal={connectedScope.signal} viewKey="acct-1" />);

	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Save on PC" }));
	});
	expect(invoke).not.toHaveBeenCalled();
	expect(screen.getByDisplayValue("Guest local edit")).toBeTruthy();
	expect(screen.getByRole("status").textContent).toMatch(/not uploaded automatically/i);
});
