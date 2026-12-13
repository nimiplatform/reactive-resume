import { createContext } from "react";

export type ResumeModelSlot = "main" | "transcribe" | "speech";
export const ResumeModelSettingsContext = createContext<((slotId?: ResumeModelSlot) => void) | null>(null);
