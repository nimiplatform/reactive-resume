/**
 * End-to-end coverage for the provider connection test.
 *
 * Everything from the oRPC procedure down is the real thing: the router (including its auth
 * middleware and error mapping), the service, `testConnection`, the failure classifier, and the
 * AES-GCM credential encryption. Only the database and the outbound HTTP call are substituted —
 * the database with an in-memory row store, the provider with a stubbed `fetch`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createRouterClient } from "@orpc/server";

const { dbMock, dbState } = vi.hoisted(() => {
	const state = { rows: [] as Record<string, unknown>[], requests: [] as Record<string, unknown>[] };

	const select = () => {
		let rows = state.rows;
		const chain = {
			from: (table: { id?: unknown }) => {
				rows = table.id === "user.id" ? [{ id: "user-1", email: "kaushik@example.test" }] : state.rows;
				return chain;
			},
			where: () => chain,
			for: async () => rows,
			orderBy: async () => rows,
			limit: async () => rows,
		};
		return chain;
	};

	const db = {
		select,
		transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
		execute: async () => undefined,
		insert: () => ({ values: async (values: Record<string, unknown>) => void state.requests.push(values) }),
		update: () => ({
			set: (values: Record<string, unknown>) => ({
				where: () => {
					const applied = state.rows.map((row) => Object.assign(row, values));
					return Object.assign(Promise.resolve(applied), { returning: async () => applied });
				},
			}),
		}),
	};

	return { dbMock: db, dbState: state };
});

vi.mock("@reactive-resume/db/client", () => ({ db: dbMock }));
vi.mock("@reactive-resume/db/schema", () => ({
	aiProvider: {
		id: "ai_provider.id",
		userId: "ai_provider.user_id",
		fastModel: "ai_provider.fast_model",
		capableModel: "ai_provider.capable_model",
		baseUrl: "ai_provider.base_url",
	},
	user: { id: "user.id" },
	aiRequest: {},
}));
vi.mock("drizzle-orm", () => ({
	and: (...conditions: unknown[]) => ({ conditions }),
	asc: (value: unknown) => ({ value }),
	desc: (value: unknown) => ({ value }),
	eq: (left: unknown, right: unknown) => ({ left, right }),
	isNull: (value: unknown) => ({ value }),
	sql: () => ({}),
}));

// Real AES-GCM credential encryption runs; it only needs a secret.
vi.mock("@reactive-resume/env/server", () => ({
	env: {
		APP_URL: "http://localhost:3000",
		AUTH_SECRET: "synthetic-test-auth-secret",
		ENCRYPTION_SECRET: "e2e-encryption-secret",
		FLAG_ALLOW_UNSAFE_AI_BASE_URL: true,
	},
}));

vi.mock("@reactive-resume/auth/config", () => ({
	auth: {
		api: {
			getSession: async () => ({ user: { id: "user-1", email: "kaushik@example.test" } }),
			verifyApiKey: async () => ({ valid: false, key: null }),
		},
	},
	verifyOAuthToken: async () => null,
}));

const { aiProvidersRouter } = await import("./router");
const { encryptCredential } = await import("../ai/credentials");

const client = createRouterClient(aiProvidersRouter, {
	context: { locale: "en-US" as const, reqHeaders: new Headers() },
});

function seedProvider(overrides: Record<string, unknown> = {}) {
	const credential = encryptCredential("sk-live-demo-key-1234");
	dbState.requests = [];

	dbState.rows = [
		{
			id: "provider-1",
			userId: "user-1",
			label: "My provider",
			provider: "openai",
			model: "gpt-4.1",
			fastModel: null,
			capableModel: null,
			baseUrl: "https://api.openai.test/v1",
			enabled: false,
			isDefault: false,
			testStatus: "untested",
			testError: null,
			lastTestedAt: null,
			lastUsedAt: null,
			createdAt: new Date("2026-08-01T00:00:00Z"),
			updatedAt: new Date("2026-08-01T00:00:00Z"),
			...credential,
			...overrides,
		},
	];
}

describe("legacy provider endpoints in the Nimi edition", () => {
	beforeEach(() => {
		seedProvider();
		vi.stubGlobal(
			"fetch",
			vi.fn(() => {
				throw new Error("Unexpected network request");
			}),
		);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each(["create", "update", "test", "setDefault", "delete"] as const)(
		"rejects %s without sending a key or changing the saved data",
		async (operation) => {
			const before = structuredClone(dbState.rows);
			const input = {
				id: "provider-1",
				label: "Legacy",
				provider: "openai" as const,
				model: "old-model",
				apiKey: "synthetic-secret",
				baseURL: "https://example.test/v1",
			};
			await expect(client[operation](input)).rejects.toMatchObject({ code: "FORBIDDEN" });
			expect(dbState.rows).toEqual(before);
			expect(dbState.requests).toHaveLength(0);
			expect(fetch).not.toHaveBeenCalled();
		},
	);
});
