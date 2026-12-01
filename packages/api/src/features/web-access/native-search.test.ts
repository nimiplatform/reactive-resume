import { afterEach, expect, it, vi } from "vite-plus/test";
import { createRouterClient } from "@orpc/server";
import { aiDestination } from "@reactive-resume/ai/types";
import { aiRouter as applicationAiRouter } from "../applications/ai";

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])(
	"never forwards a provider-owned search, including with an old approval (%s)",
	async (approved) => {
		const external = vi.fn(() => {
			throw new Error("Unexpected external request");
		});
		vi.stubGlobal("fetch", external);
		const id = "previous-inference-connection";
		const headers = new Headers();
		if (approved) {
			headers.set("x-ai-native-search", "1");
			headers.set("x-ai-destination", aiDestination({ id, recipientVersion: "a".repeat(64) }));
		}
		const user = {
			id: "search-owner",
			name: "Search Example",
			email: "search@example.test",
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		};
		const caller = createRouterClient(applicationAiRouter, {
			context: {
				locale: "en-US",
				reqHeaders: headers,
				authentication: { method: "session", user, permissions: ["read", "write", "delete"] },
			},
		});
		await expect(caller.searchPostings({ query: "game designer", aiProviderId: id })).rejects.toMatchObject({
			code: approved ? "BAD_REQUEST" : "FORBIDDEN",
		});
		expect(external).not.toHaveBeenCalled();
	},
);
