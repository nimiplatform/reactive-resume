import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";
import { parse } from "yaml";

it("reserves Nimi release tags for their respective publisher workflows", () => {
	const workflows = new URL("../.github/workflows/", import.meta.url);
	const publishers = readdirSync(workflows)
		.filter((name) => /\.ya?ml$/.test(name))
		.flatMap((name) => {
			const config = parse(readFileSync(new URL(name, workflows), "utf8"));
			return (config.on?.push?.tags ?? []).map((tag: string) => [name, tag]);
		});
	expect(publishers.sort()).toEqual([
		["nimi-app-release.yml", "v*"],
		["nimi-storefront-release.yml", "storefront-*-v*"],
		["nimi-web-release.yml", "web-v*"],
	]);
});

it.each([
	["complete GHCR index", "", false, false, 0, 1],
	["missing GHCR source", "ghcr.io/example/app", false, false, 1, 0],
	["incomplete GHCR index", "", true, false, 1, 0],
	["registry changes copied digest", "", false, true, 1, 1],
])("promotes complete SHA indexes: %s", (_name, missing, incomplete, changed, status, copies) => {
	const directory = mkdtempSync(join(tmpdir(), "docker-promotion-"));
	const ghcr = "ghcr.io/example/app";
	const commit = "a".repeat(40);
	const digest = `sha256:${"b".repeat(64)}`;
	const log = join(directory, "copies");
	const output = join(directory, "output");
	const index = (architectures: string[]) =>
		JSON.stringify({ manifests: architectures.map((architecture) => ({ platform: { os: "linux", architecture } })) });

	try {
		writeFileSync(log, "");
		writeFileSync(output, "");
		writeFileSync(join(directory, "complete.json"), index(["amd64", "arm64"]));
		writeFileSync(join(directory, "incomplete.json"), index(["amd64"]));
		writeFileSync(join(directory, "sleep"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
		// Registry fixture accepts only index inspection and digest-addressed copies.
		// Any build, pull/tag/push, or annotation mutation exits unsuccessfully.
		writeFileSync(
			join(directory, "docker"),
			`#!/usr/bin/env bash
set -euo pipefail
[[ "$1 $2" == "buildx imagetools" ]] || exit 2
case "$3" in
  inspect)
    [[ -z "$MISSING" || "$4" != "$MISSING:sha-$COMMIT_SHA" ]] || exit 1
    if [[ "$5" == "--raw" ]]; then
      if [[ "$INCOMPLETE" == true ]]; then
        cat "$FIXTURE/incomplete.json"
      else
        cat "$FIXTURE/complete.json"
      fi
    elif [[ "$CHANGED" == true && "$4" != *:sha-* ]]; then
      printf '"sha256:%064d"\\n' 0
    else
      printf '"%s"\\n' "$DIGEST"
    fi
    ;;
  create)
    shift 3
    tags=()
    while [[ "$1" == --tag ]]; do tags+=("$2"); shift 2; done
    [[ $# == 1 && "$1" == *@"$DIGEST" ]] || exit 2
    printf '%s\\n' "$*" "${"$"}{tags[@]}" >> "$COPY_LOG"
    ;;
  *) exit 2 ;;
esac
`,
			{ mode: 0o755 },
		);
		const result = spawnSync(
			"bash",
			[
				"-c",
				'export PATH="$(cd "$FIXTURE" && pwd):$PATH"; exec bash "$1"',
				"promotion-test",
				fileURLToPath(new URL("./docker/promote.sh", import.meta.url)),
			],
			{
				encoding: "utf8",
				env: {
					...process.env,
					PATH: `${directory}${delimiter}${process.env.PATH}`,
					COMMIT_SHA: commit,
					GHCR_IMAGE: ghcr,
					GITHUB_OUTPUT: output,
					DOCKER_METADATA_OUTPUT_JSON: JSON.stringify({
						tags: [`${ghcr}:latest`, `${ghcr}:v6.0.0`],
					}),
					MISSING: missing,
					INCOMPLETE: String(incomplete),
					CHANGED: String(changed),
					FIXTURE: directory,
					DIGEST: digest,
					COPY_LOG: log,
				},
			},
		);
		expect(result.status, result.stderr).toBe(status);
		const copied = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
		if (copies === 0) {
			expect(copied).toEqual([]);
			expect(readFileSync(output, "utf8")).toBe("");
		} else if (changed) {
			expect(copied).toHaveLength(3);
			expect(result.stdout).toContain("Digest changed while promoting");
			expect(readFileSync(output, "utf8")).toBe("");
		} else {
			expect(copied).toEqual([`${ghcr}@${digest}`, `${ghcr}:latest`, `${ghcr}:v6.0.0`]);
			expect(readFileSync(output, "utf8")).toBe(`ghcr_digest=${digest}\n`);
		}
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
