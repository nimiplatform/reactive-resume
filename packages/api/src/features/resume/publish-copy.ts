import { ORPCError } from "@orpc/server";
import z from "zod";
import { fetchPublic } from "@reactive-resume/utils/url-security.node";
import { protectedProcedure } from "../../context";
import { resumeService } from "./service";

const instanceOrigin = z.url({ protocol: /^https$/ }).refine((value) => {
	const address = new URL(value);
	return !address.username && !address.password && address.pathname === "/" && !address.search && !address.hash;
}, "Enter the HTTPS origin of your Reactive Resume instance.");

export const sendToInstance = protectedProcedure
	.route({ tags: ["Internal"] })
	.input(z.object({ id: z.string(), origin: instanceOrigin, apiKey: z.string().trim().min(1).max(4096) }))
	.output(z.object({ editUrl: z.url() }))
	.handler(async ({ context, input, signal }) => {
		const resume = await resumeService.getById({ id: input.id, userId: context.user.id });
		const destination = new URL("/api/openapi/resumes/import", input.origin);
		const response = await fetchPublic(destination, {
			method: "POST",
			headers: { "content-type": "application/json", "x-api-key": input.apiKey },
			body: JSON.stringify({ data: resume.data }),
			signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
		});
		if (!response.ok) {
			throw new ORPCError("BAD_GATEWAY", { message: `The selected instance returned HTTP ${response.status}.` });
		}
		const remoteId = z
			.string()
			.regex(/^[a-zA-Z0-9_-]{1,128}$/)
			.parse(await response.json());
		return { editUrl: new URL("/builder/" + remoteId + "?mode=share", destination).href };
	});
