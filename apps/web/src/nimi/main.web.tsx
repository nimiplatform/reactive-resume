import { createWebNimiAppSession, type NimiRemoteAppConfig } from "@nimiplatform/kit/auth/app/web";
import { mountResume } from "./mount";

declare const __NIMI_APP_WEB_CONFIG__: NimiRemoteAppConfig;
const dispose = mountResume(createWebNimiAppSession(__NIMI_APP_WEB_CONFIG__), "web");
if (import.meta.hot) import.meta.hot.dispose(dispose);
