import type { NimiLocalAppAIConsumptionClient, NimiLocalAppAIConfigClient } from "@nimiplatform/sdk/app";
import { withResumeRuntime } from "@reactive-resume/api/features/ai/runtime";
import { runStartupChecks } from "./startup/checks";

export async function openResumeWorkspace(
	services: { ai: NimiLocalAppAIConsumptionClient; aiConfig: NimiLocalAppAIConfigClient },
	signal: AbortSignal,
) {
	await runStartupChecks();
	signal.throwIfAborted();
	const { initializeAuth } = await import("@reactive-resume/auth/config");
	await initializeAuth();
	const { createApp } = await import("./http/app");
	const app = createApp({ serveStatic: false, trustedClient: () => "127.0.0.1" });
	const { startCareerScheduler } = await import("./startup/career-scheduler");
	const { startStorageCleanupScheduler } = await import("./startup/storage-cleanup");
	const { runCareerJobs } = await import("@reactive-resume/api/features/career/jobs");
	signal.throwIfAborted();
	const career = startCareerScheduler(() => withResumeRuntime({ ...services, signal }, runCareerJobs));
	const cleanup = startStorageCleanupScheduler();
	return {
		stop: async () => {
			await Promise.all([career.stop(), cleanup.stop()]);
		},
		fetch(request: Request) {
			signal.throwIfAborted();
			const bound = new Request(request, { signal: AbortSignal.any([request.signal, signal]) });
			return withResumeRuntime({ ...services, signal: bound.signal }, () => app.fetch(bound));
		},
	};
}
