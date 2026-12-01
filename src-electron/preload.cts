import { installNimiElectronRuntimeBridge } from "@nimiplatform/kit/shell/electron/preload-cjs";
import { contextBridge, ipcRenderer } from "electron";

installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer });
