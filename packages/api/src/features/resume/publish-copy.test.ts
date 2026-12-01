import { beforeEach, expect, it, vi } from "vite-plus/test";
import { createRouterClient } from "@orpc/server";
import { sendToInstance } from "./publish-copy";

const calls = vi.hoisted(() => ({ load: vi.fn(), send: vi.fn() }));
vi.mock("./service", () => ({ resumeService: { getById: calls.load } }));
vi.mock("@reactive-resume/utils/url-security.node", () => ({ fetchPublic: calls.send }));
const user = {
	id: "document-owner",
	name: "Fictional",
	email: "owner@example.test",
	emailVerified: true,
	createdAt: new Date(),
	updatedAt: new Date(),
};
const client = createRouterClient(
	{ sendToInstance },
	{
		context: {
			locale: "en-US",
			reqHeaders: new Headers(),
			authentication: { method: "session", user, permissions: ["read", "write", "delete"] },
		},
	},
);
const input = { id: "one-resume", origin: "https://resume.example.test", apiKey: "test-instance-credential" };
beforeEach(() => {
	vi.resetAllMocks();
});

it("sends only the chosen owner's saved resume and returns the private review location", async () => {
	const data = { basics: { name: "Fictional Example" } };
	calls.load.mockResolvedValue({ data, id: "one-resume", isPublic: true });
	calls.send.mockResolvedValue(Response.json("new-draft"));
	await expect(client.sendToInstance(input)).resolves.toEqual({
		editUrl: "https://resume.example.test/builder/new-draft?mode=share",
	});
	expect(calls.load).toHaveBeenCalledExactlyOnceWith({ id: input.id, userId: "document-owner" });
	expect(calls.send).toHaveBeenCalledExactlyOnceWith(
		new URL("/api/openapi/resumes/import", input.origin),
		expect.objectContaining({
			method: "POST",
			headers: { "content-type": "application/json", "x-api-key": input.apiKey },
			body: JSON.stringify({ data }),
		}),
	);
});

it.each(["http://example.test", "https://user:password@example.test", "https://example.test/private"])(
	"rejects an invalid destination before reading or sending the resume (%s)",
	async (origin) => {
		await expect(client.sendToInstance({ ...input, origin })).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(calls.load).not.toHaveBeenCalled();
		expect(calls.send).not.toHaveBeenCalled();
	},
);

it("does not follow a redirect or return another site's editor link", async () => {
	calls.load.mockResolvedValue({ data: {} });
	calls.send.mockResolvedValue(
		new Response(null, { status: 302, headers: { location: "https://different.example.test" } }),
	);
	await expect(client.sendToInstance(input)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
	expect(calls.send).toHaveBeenCalledTimes(1);
});
