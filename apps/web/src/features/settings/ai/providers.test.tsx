import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
// @vitest-environment happy-dom
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { ResumeModelSettingsContext } from "./model-settings-context";
import { ProvidersSection } from "./providers";

afterEach(cleanup);
function open(openSettings: (() => void) | null) {
	const i18n = setupI18n();
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	render(
		<I18nProvider i18n={i18n}>
			<ResumeModelSettingsContext.Provider value={openSettings}>
				<ProvidersSection />
			</ResumeModelSettingsContext.Provider>
		</I18nProvider>,
	);
}
it("opens the host model settings without soliciting a private key", () => {
	const configure = vi.fn();
	open(configure);
	fireEvent.click(screen.getByRole("button", { name: "Open model settings" }));
	expect(configure).toHaveBeenCalledExactlyOnceWith();
	expect(screen.queryByRole("textbox")).toBeNull();
});
it("does not offer an unavailable configuration action outside the host", () => {
	open(null);
	expect(screen.getByRole("heading", { name: "AI models" })).toBeTruthy();
	expect(screen.queryByRole("button")).toBeNull();
});
