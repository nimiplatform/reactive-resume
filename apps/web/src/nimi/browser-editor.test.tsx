import type { NimiAppScope } from "@nimiplatform/app-shell";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import BrowserEditor from "./browser-editor";
import { documentGrantKey } from "./business-binding";

const access = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("./browser-document-client", () => ({
	callDocument: access.read,
	DocumentAccessUnavailable: class extends Error {},
	documentIssue: () => "Request failed",
}));
vi.mock("../libs/locale", () => ({ loadLocale: async () => {} }));
vi.mock("../features/resume/export/pdf-document", () => ({ createResumePdfBlob: vi.fn() }));
vi.mock("../features/resume/preview/preview.browser", () => ({ ResumePreviewClient: () => null }));
vi.mock("../components/input/rich-text-extensions", () => ({ richTextExtensions: [] }));
vi.mock("@tiptap/react", () => ({ useEditor: () => null, EditorContent: () => null }));

afterEach(() => {
	cleanup();
	sessionStorage.removeItem(documentGrantKey);
	vi.unstubAllGlobals();
});

it("closes only the current document, protects a dirty draft, and can reopen a valid grant", async () => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const identitySignal = new AbortController().signal;
	const scope = { viewKey: "browser", signal: identitySignal } as NimiAppScope;
	access.read.mockImplementation(async (_scope: unknown, _code: string, operation: string) =>
		operation === "resume.status"
			? { state: "active", grant: "sample" }
			: {
					owner: "editor",
					account: "Example",
					name: "Sample resume",
					updatedAt: "2026-01-01",
					data: { basics: { headline: "Designer" }, summary: { content: "" } },
				},
	);
	render(<BrowserEditor scope={scope} identitySignal={identitySignal} />);
	fireEvent.click(screen.getByRole("button", { name: "Request connection" }));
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
