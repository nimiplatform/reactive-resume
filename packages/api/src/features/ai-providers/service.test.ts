import type { aiProvider } from "@reactive-resume/db/schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { recipientVersion, serverProviderId } from "./identity";
import { aiProvidersService } from "./service";

vi.mock("@reactive-resume/env/server", () => ({ env: { AUTH_SECRET: "isolated-recipient-fixture" } }));
vi.mock("@reactive-resume/db/client", () => ({ db: {} }));

const row: typeof aiProvider.$inferSelect = {
	id: serverProviderId("alice"),
	userId: "alice",
	label: "Nimi",
	provider: "nimi",
	model: "fixture",
	fastModel: null,
	capableModel: null,
	baseUrl: null,
	enabled: true,
	isDefault: true,
	userDisabled: false,
	testStatus: "ready",
	testError: null,
	testErrorKind: null,
	encryptedApiKey: "",
	apiKeySalt: "",
	apiKeyHash: "",
	apiKeyPreview: "",
	lastTestedAt: null,
	lastUsedAt: null,
	createdAt: new Date(),
	updatedAt: new Date(),
};

describe("Nimi recipient authorization", () => {
	it("refuses foreign and retired private recipients before reading credentials", async () => {
		for (const id of [serverProviderId("bob"), "old-personal-provider"]) {
			await expect(aiProvidersService.getRunnableById({ userId: "alice", id })).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
		}
	});
	it("keeps approval stable across label edits and invalidates it on recipient or revision changes", () => {
		const binding = JSON.stringify(["record", "1"]);
		const approved = recipientVersion(row, binding);
		expect(recipientVersion({ ...row, label: "Renamed" }, binding)).toBe(approved);
		for (const change of [{ userId: "bob" }, { id: "other" }, { model: "new selection" }]) {
			expect(recipientVersion({ ...row, ...change }, binding)).not.toBe(approved);
		}
		expect(recipientVersion(row, JSON.stringify(["other record", "1"]))).not.toBe(approved);
		expect(recipientVersion(row, JSON.stringify(["record", "2"]))).not.toBe(approved);
	});
});
