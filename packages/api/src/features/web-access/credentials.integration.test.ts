import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { aiDestination } from "@reactive-resume/ai/types";
import { truncateCascade } from "../../test-database";
import { testResumeRuntime } from "../../test-nimi-runtime";
import { withAiDestination } from "../ai/destination";

const fixture = vi.hoisted(() => ({ db: undefined as ReturnType<typeof drizzle> | undefined }));
const env = vi.hoisted(() => ({
	AUTH_SECRET: "synthetic-test-auth-secret",
	ENCRYPTION_SECRET: "integration-test-encryption-secret-32-chars",
	WEB_ACCESS_PROVIDER: "" as "" | "firecrawl" | "tavily" | "exa",
	WEB_ACCESS_API_KEY: "",
	WEB_ACCESS_API_URL: "",
	WEB_SEARCH_SEARXNG_URL: "",
	AI_PROVIDER: "",
	AI_MODEL: "",
	AI_API_KEY: "",
	AI_BASE_URL: "",
}));
vi.mock("@reactive-resume/env/server", () => ({ env }));
vi.mock("@reactive-resume/db/client", () => ({
	get db() {
		return fixture.db;
	},
}));

// Opt in with a disposable PostgreSQL database. Each run owns and removes a separate schema.
describe.skipIf(!process.env.INTEGRATIONS_TEST_DATABASE_URL)("integration credentials and server precedence", () => {
	let web: typeof import("./credentials").webAccessService;
	let ai: typeof import("../ai-providers/service").aiProvidersService;
	let pool: Pool;
	let admin: Pool;
	const schemaName = `integrations_test_${randomUUID().replaceAll("-", "")}`;
	beforeAll(async () => {
		admin = new Pool({ connectionString: process.env.INTEGRATIONS_TEST_DATABASE_URL });
		await admin.query(`CREATE SCHEMA ${schemaName}`);
		pool = new Pool({
			connectionString: process.env.INTEGRATIONS_TEST_DATABASE_URL,
			options: `-c search_path=${schemaName}`,
		});
		fixture.db = drizzle({ client: pool });
		const migrations = new URL("../../../../../migrations/", import.meta.url);
		for (const name of (await readdir(migrations)).filter((name) => /^\d+_/.test(name)).sort()) {
			await pool.query(
				(await readFile(new URL(`${name}/migration.sql`, migrations), "utf8")).replaceAll('"public".', ""),
			);
		}
		web = (await import("./credentials")).webAccessService;
		ai = (await import("../ai-providers/service")).aiProvidersService;
	}, 30_000);
	afterAll(async () => {
		await pool?.end();
		await admin?.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
		await admin?.end();
	});
	beforeEach(async () => {
		Object.assign(env, {
			ENCRYPTION_SECRET: "integration-test-encryption-secret-32-chars",
			WEB_ACCESS_PROVIDER: "",
			WEB_ACCESS_API_KEY: "",
			WEB_ACCESS_API_URL: "",
			WEB_SEARCH_SEARXNG_URL: "",
			AI_PROVIDER: "",
			AI_MODEL: "",
			AI_API_KEY: "",
			AI_BASE_URL: "",
		});
		await truncateCascade(pool, ["user", "released_username"]);
		await pool.query(
			"INSERT INTO \"user\" (id,name,email,username,display_username) VALUES ('alice','alice','alice@example.test','alice','alice'),('bob','bob','bob@example.test','bob','bob')",
		);
	});

	it("encrypts personal keys, isolates accounts, and replaces or removes one selected connection", async () => {
		expect(await web.resolve("alice")).toBeNull();
		await web.save("bob", "firecrawl", "fc-bob-secret");
		for (const provider of ["firecrawl", "tavily", "exa"] as const) {
			await web.save("alice", provider, `${provider}-personal`);
			expect(await web.resolve("alice")).toMatchObject({ provider, apiKey: `${provider}-personal` });
			expect(await web.resolve("bob")).toEqual({
				provider: "firecrawl",
				apiUrl: "https://api.firecrawl.dev",
				apiKey: "fc-bob-secret",
			});
			const saved = (await pool.query("SELECT user_id, encrypted_api_key FROM web_access_credentials")).rows;
			expect(saved).toHaveLength(2);
			expect(JSON.stringify(saved)).not.toContain(`${provider}-personal`);
			expect(JSON.stringify(saved)).not.toContain("fc-bob-secret");
		}
		await web.delete("alice");
		expect(await web.resolve("alice")).toBeNull();
		expect(await web.resolve("bob")).toMatchObject({ provider: "firecrawl", apiKey: "fc-bob-secret" });
		expect(await web.status("alice")).toMatchObject({
			configured: false,
			provider: null,
			search: false,
			read: true,
			builtInReader: true,
		});
		env.WEB_SEARCH_SEARXNG_URL = "http://searxng:8080";
		expect(await web.status("alice")).toMatchObject({ configured: false, provider: null, search: true });
		env.WEB_SEARCH_SEARXNG_URL = "";
		env.ENCRYPTION_SECRET = "";
		expect(await web.status("alice")).toMatchObject({ managed: false, configured: false, canSave: false });
		await expect(web.save("alice", "firecrawl", "secret")).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
		await expect(web.delete("alice")).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
	});

	it("uses server credentials without encryption and restores personal connections when disabled", async () => {
		await web.save("alice", "exa", "personal-exa");
		Object.assign(env, { WEB_ACCESS_PROVIDER: "tavily", WEB_ACCESS_API_KEY: "server-tavily" });
		expect(await web.resolve("alice")).toEqual({ provider: "tavily", apiKey: "server-tavily" });
		expect(await web.status("alice")).toMatchObject({ managed: true, provider: "tavily", canSave: false });
		await expect(web.save("alice", "exa", "override")).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(web.delete("alice")).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(JSON.stringify(await web.status("alice"))).not.toContain("server-tavily");
		Object.assign(env, {
			WEB_ACCESS_PROVIDER: "firecrawl",
			WEB_ACCESS_API_KEY: "",
			WEB_ACCESS_API_URL: "http://firecrawl:3002",
			ENCRYPTION_SECRET: "",
		});
		expect(await web.resolve("bob")).toEqual({ provider: "firecrawl", apiKey: "", apiUrl: "http://firecrawl:3002" });
		Object.assign(env, {
			WEB_ACCESS_PROVIDER: "",
			WEB_ACCESS_API_URL: "",
			ENCRYPTION_SECRET: "integration-test-encryption-secret-32-chars",
		});
		expect(await web.resolve("alice")).toEqual({ provider: "exa", apiKey: "personal-exa" });
	});

	it("keeps the owner's thread recipient stable without storing inference credentials", async () => {
		const host = testResumeRuntime();
		await host.run(async () => {
			const [initial] = await ai.list({ userId: "alice" });
			if (!initial) throw new Error("Missing model selection");
			expect(initial).toMatchObject({
				provider: "nimi",
				testStatus: "ready",
				apiKeyPreview: "",
				apiKeyFingerprint: "",
			});
			host.record.name = "Renamed";
			await ai.markUsed({ userId: "alice", id: initial.id });
			expect((await ai.list({ userId: "alice" }))[0]?.recipientVersion).toBe(initial.recipientVersion);
			expect((await ai.list({ userId: "bob" }))[0]?.id).not.toBe(initial.id);
			host.state.available = false;
			expect(await ai.list({ userId: "alice" })).toEqual([]);
		});
	});

	it("retains web test failures, clears them on replacement, and rejects stale test writes", async () => {
		await web.save("alice", "tavily", "old-key");
		const connection = await web.resolve("alice", true);
		const failed = { search: { success: false, error: "auth" }, read: { success: false, error: "auth" } };
		await web.recordTest("alice", connection, failed);
		expect(await web.status("alice")).toMatchObject({ configured: true, search: false, testResult: failed });
		expect(await web.resolve("alice")).toBeNull();
		expect(await web.resolve("alice", true)).toMatchObject({ apiKey: "old-key" });
		await web.save("alice", "exa", "new-key");
		await web.recordTest("alice", connection, failed);
		expect(await web.status("alice")).toMatchObject({ provider: "exa", search: true, testResult: null });
	});

	it("binds web consent to the same credential snapshot used for reading", async () => {
		const { withWebDestination } = await import("../ai/destination");
		await web.save("alice", "tavily", "first-key");
		const approved = await web.status("alice");
		await web.save("alice", "tavily", "replacement-key");
		await expect(withWebDestination(approved.revision, () => web.resolve("alice"))).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});

	it("keeps paid writing reviews with their input version, isolates owners, and discards a late older result", async () => {
		const { beginWritingReview, saveWritingReview, readWritingReview } = await import("../ai/writing-review");
		await pool.query(
			`INSERT INTO resume (id,user_id,name,slug,data) VALUES ('resume-alice','alice','Resume','resume','{}'),('resume-bob','bob','Resume','resume','{}')`,
		);
		const input = {
			resumeId: "resume-alice",
			userId: "alice",
			inputText: "Original wording",
			passages: [{ id: "p1", where: "Summary", text: "Original wording" }],
			review: { summary: "Latest review", suggestions: [], strengths: [], jdAlignment: null },
			requestedAt: new Date("2026-10-31T10:00:02Z"),
			reviewedAt: new Date("2026-10-31T10:00:03Z"),
		};
		const older = await beginWritingReview("alice", "resume-alice");
		const newer = await beginWritingReview("alice", "resume-alice");
		await saveWritingReview({ ...input, requestGeneration: newer.generation });
		await saveWritingReview({
			requestGeneration: older.generation,
			...input,
			inputText: "Old wording",
			review: { ...input.review, summary: "Old review" },
			requestedAt: input.requestedAt,
		});
		expect(await readWritingReview("alice", "resume-alice")).toMatchObject({
			inputText: "Original wording",
			review: { summary: "Latest review" },
			aiUsage: null,
		});
		const pendingReview = await beginWritingReview("alice", "resume-alice");
		expect(await readWritingReview("alice", "resume-alice")).toMatchObject({ review: { summary: "Latest review" } });
		await saveWritingReview({ ...input, requestGeneration: pendingReview.generation });
		expect((await readWritingReview("alice", "resume-alice"))?.reviewedAt.getTime()).toBeGreaterThan(
			input.reviewedAt.getTime(),
		);
		await expect(readWritingReview("bob", "resume-alice")).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			saveWritingReview({ ...input, requestGeneration: newer.generation, resumeId: "resume-bob" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await pool.query(`UPDATE resume SET trashed_at=now() WHERE id='resume-alice'`);
		await expect(saveWritingReview({ ...input, requestGeneration: newer.generation })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await pool.query(`DELETE FROM "user" WHERE id='alice'`);
		expect((await pool.query("SELECT * FROM resume_writing_review")).rows).toHaveLength(0);
	});

	it("rejects a changed Nimi record at the actual recipient boundary", async () => {
		const host = testResumeRuntime();
		await host.run(async () => {
			const [first] = await ai.list({ userId: "alice" });
			if (!first) throw new Error("Missing model selection");
			host.record.revision = "2";
			await expect(
				withAiDestination(aiDestination(first), () => ai.getDefaultRunnable({ userId: "alice" })),
			).rejects.toMatchObject({ code: "CONFLICT" });
		});
	});
});
