import { createDesktopNimiAppSession } from "@nimiplatform/kit/auth/app/desktop";
import { installNimiShellRuntimeBridge } from "@nimiplatform/kit/shell/renderer/bridge";
import { mountResume } from "./mount";

installNimiShellRuntimeBridge();
const dispose = mountResume(createDesktopNimiAppSession(), "desktop");
if (import.meta.hot) import.meta.hot.dispose(dispose);
