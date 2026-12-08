import { createContext } from "react";

export type DesktopShellInvoke = <T = unknown>(command: string, payload?: Record<string, unknown>) => Promise<T>;

export const DesktopShellInvokeContext = createContext<DesktopShellInvoke | null>(null);
