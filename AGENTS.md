# Reactive Resume: agent instructions

This is the index for coding agents. It holds hard rules and pointers; detail lives in the linked files. The other area
guide is `apps/mobile/AGENTS.md` (read it before mobile work). Agent reference docs are in `.agents/docs/` (start at
its `README.md`); contributor docs are in `docs/contributing/`. Scripts and config win when a doc disagrees with them.

<!-- caveman-begin -->

Respond terse like smart caveman. All technical substance stay. Only fluff die.

Rules:

- Drop: articles (a/an/the), filler (just/really/basically), pleasantries, hedging
- Fragments OK. Short synonyms. Technical terms exact. Code unchanged.
- Pattern: [thing] [action] [reason]. [next step].
- Not: "Sure! I'd be happy to help you with that."
- Yes: "Bug in auth middleware. Fix:"

Switch level: /caveman lite|full|ultra|wenyan-lite|wenyan-full|wenyan-ultra
Stop: "stop caveman" or "normal mode"

Auto-Clarity: drop caveman for security warnings, irreversible actions, user confused. Resume after.

Boundaries: code/commits/PRs written normal.
<!-- caveman-end -->

## Hard rules

- Check `git status --short` before editing and preserve unrelated changes. Set work aside with a WIP commit; plain
  `git stash` shares one stack across every worktree.
- **Web and mobile parity**: a user-facing change in `apps/web` gets the matching change in `apps/mobile` in the same
  work, and the reverse. Share logic through workspace packages. Owner-approved exceptions are listed in
  `apps/mobile/AGENTS.md`.
- **Old clients keep working**: mobile binaries stay installed for weeks, and every mobile change ships as a store
  build (no OTA). Keep API changes backward compatible and deploy the backend before mobile changes that depend on it.
- Never add AI attribution, AI co-author trailers or session links to commits or PRs. Commits follow Conventional
  Commits (enforced by the commit-msg hook).
- Keep credentials, personal resume data and production identifiers out of source, logs, fixtures and PRs.
- Ticket notes (delivery logs, handoffs, review results) go on the Linear issue as a comment, never into repo files.

## Specs and review

- Tickets: Linear team `RX` (`RX-<n>`); public reports: GitHub issues. How to read them: `.agents/docs/issue-tracker.md`.
- Review rules: `CODING_STANDARDS.md`. Decision records: `.agents/docs/decisions/`.
- Runbooks (container publishing, mobile CI and releases, Turbo remote cache): `.agents/docs/runbooks/`.

## Environment

- Node 26 (`.nvmrc`). This machine's default may be newer; run commands as `mise exec node@26 -- <cmd>` when
  `node -v` isn't 26. pnpm version: root `packageManager`.
- Setup, `.env.local`, dev servers, storage and database workflow: `docs/contributing/development.mdx`. Local Postgres,
  Redis and SeaweedFS come from `compose.dev.yml`; host-run code uses `localhost`, containers use service names.
- Root `.env` is auto-loaded by `packages/env`; root dev and `db:*` scripts load `.env.local` through `dotenvx`; tests,
  builds and `pnpm start` load neither, so export what they need or use the scripts below.

## Commands

```sh
pnpm check:affected                              # changed packages: typecheck, tests (DB suites included), boundaries, lint, format
pnpm test:db exec -- pnpm --filter @reactive-resume/api test   # DB suites on per-worktree databases, no silent skips
pnpm test:e2e:local --build [spec]               # Playwright on a per-worktree DB, port and storage
pnpm --filter mobile test                        # mobile Jest tests (jest-expo, not Vitest)
pnpm lingui:extract                              # web, mobile and PDF catalogs; run before building
pnpm lingui:check                                # catalogs match source (CI gate)
pnpm locales:diff [--base <ref>]                 # lost translations, placeholder/tag mismatches vs base
pnpm ci:logs [run or job URL]                    # failure blocks from a CI run, even while it's still running
pnpm check:agent-docs                            # paths named in agent docs exist, AGENTS.md size, no ignored files tracked
pnpm docs:gen                                    # regenerate the OpenAPI spec after API contract changes
```

- One package: `pnpm --filter <name> test [file]` (paths relative to the package; no extra `--`). Package names come
  from each `package.json`: apps are `web`, `server`, `mobile`; shared packages are `@reactive-resume/<name>`.
- `--filter <pkg> exec vp test run <file> -t "<name>"` runs one test. Most scripts use `--passWithNoTests`, so a green
  run with zero tests proves nothing.
- `check:affected` compares against `TURBO_SCM_BASE` (default `origin/main`; fetch first if stale) and needs the local
  Postgres from `compose.dev.yml`, because it runs tests through `test:db exec`.
- Send long-running output to a log file and read it with `tail` or `rg`; find background jobs with `pgrep -f <tag>`,
  not a full `ps` listing.

## Ownership map

| Area                                                       | Owner                                                                                                                                                      |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web routes and workflows                                   | `apps/web/src/routes` (file-based; never hand-edit `routeTree.gen.ts`), `apps/web/src/features`                                                            |
| Mobile screens and workflows                               | `apps/mobile/app` (Expo Router), `apps/mobile/src/features`; layout and checks in `apps/mobile/AGENTS.md`                                                  |
| Server HTTP, startup, static pages, MCP transport, OpenAPI | `apps/server/src/{http,rpc,mcp,openapi,static,startup}`                                                                                                    |
| Public resume web page (server-rendered)                   | `apps/server/src/static/resume-page.ts`; HTML shell and SEO in `apps/server/src/static/web.ts`                                                             |
| API routers and business logic                             | `packages/api/src/features/<feature>` (`router.ts`, `service.ts`); use `protectedProcedure` from `packages/api/src/context.ts`                             |
| API input/output DTOs                                      | `packages/api/src/dto/<feature>.ts`                                                                                                                        |
| Auth                                                       | `packages/auth` (Better Auth); `apps/server/src/http/auth.ts` delegates to it                                                                              |
| DB schema and client                                       | `packages/db/src/schema/<area>.ts`, config `packages/db/drizzle.config.ts`, SQL in `migrations/`                                                           |
| Server env validation                                      | `packages/env/src/server.ts`                                                                                                                               |
| Resume, template and application schemas                   | `packages/schema` (fixtures: `defaultResumeData` in `packages/schema/src/resume/default.ts`, `sampleResumeData` in `packages/schema/src/resume/sample.ts`) |
| Pure resume behaviour (JSON Patch, icons)                  | `packages/resume`                                                                                                                                          |
| PDF rendering                                              | `packages/pdf` (templates through `src/forme`; shared filtering in `packages/pdf/src/templates/shared/filtering.ts`)                                       |
| PDF.js viewer and canvas UI                                | `apps/web/src/features/resume/preview`, `apps/web/src/features/ats-checker`; never `packages/pdf`                                                          |
| DOCX export                                                | `packages/docx`                                                                                                                                            |
| MCP tools, prompts, server card                            | `packages/mcp` (tool annotation review: `packages/mcp/src/fixtures/tool-annotations.md`)                                                                   |
| Generic UI primitives and styles                           | `packages/ui` (styles in `packages/ui/src/styles/`); web design rules in `apps/web/DESIGN.md`                                                              |
| Other support packages                                     | `packages/{fonts,email,import,ai,utils,config}`; `packages/dsh-plugin` is a separately published plugin                                                    |
| Dev-only scripts                                           | `tooling/`, never `packages/`                                                                                                                              |

`packages/utils` takes a helper only when no domain package owns it: JSON Patch belongs in `@reactive-resume/resume`,
DOCX builders in `@reactive-resume/docx`.

## Package boundaries

`pnpm exec turbo boundaries` enforces them. Import other workspaces by package name and export map, never through a
`src` path or path alias. Runtime-specific code sits behind explicit subpaths (`@reactive-resume/pdf/browser`,
`@reactive-resume/pdf/server`, `@reactive-resume/env/server`); root exports stay environment-neutral. Wildcard exports
are only for file-like leaf surfaces (`@reactive-resume/ui/components/*`, `@reactive-resume/ui/hooks/*`, schema model
files).

## Changes that touch several places

- **Resume data shape**: `packages/schema/src/resume/*`, then DTOs, importers, PDF rendering, web and mobile forms.
- **New DB column or table**: `packages/db/src/schema/*`, then `pnpm db:generate`. Also check the feature's `crud.ts`
  update allow-list, the account export in `packages/api/src/features/auth`, and the DTO. To rebase a branch's
  migration onto a newer `main`, delete the branch's migration folder and regenerate it so its snapshot chains on.
- **API contract change**: `pnpm docs:gen`, then `pnpm --filter server test src/openapi` (it counts schemas).
- **New env var**: `packages/env/src/server.ts`, `.env.example`, and `turbo.json` (`globalPassThroughEnv` plus the
  test-task `env` arrays; Turbo's strict env mode hides unlisted variables). Deployment aliases:
  `packages/env/src/deployment.ts`.
- **User-facing strings**: Lingui macros, then `pnpm lingui:extract` (both apps). Translations workflow:
  `docs/contributing/translations.mdx` and the `.agents/skills/fill-translations` skill. Glossary: root `GLOSSARY.md`.
- **New template**: `packages/schema/src/templates.ts`, `packages/pdf/src/templates/index.ts`, source in
  `packages/pdf/src/templates/<name>/`, previews under `apps/web/public/templates/` (command in `apps/web/DESIGN.md`).
- **Public marketing route**: the TanStack route plus its server fallback and SEO in `apps/server/src/static/web.ts`;
  Vite's dev fallback hides production 404s.
- **Mobile build**: Fastlane lives in `tooling/mobile`. Mobile store publishing is retired in the Nimi fork.
- **Career or workspace behaviour**: update the mapped user guides and screenshots; see "Keep product guides current"
  in `docs/contributing/career-platform.mdx`.

## Finish checks

- After edits: `pnpm exec vp lint --fix <paths>`, then `pnpm exec vp fmt <paths>` (keep side-effect import order).
- Before handing off: `pnpm check:affected` (or `pnpm lint:agent` and `pnpm format:check` plus the package tests you
  touched), DB suites through `pnpm test:db exec`, and the production build for runtime or bundling changes. Report
  skipped checks and failures as they are.
- `pnpm check` mutates files (translations, lint fixes, formatting); review its diff.
- Lint and format rules live in `vite.config.ts`. A suppression names its rule and the reason.

See the [local development notes](.agents/docs/README.md#local-development-notes) for database, storage, email and test setup.

<!-- nimicoding:managed:agents:start -->
# Nimi Coding Managed Block

- Canonical product authority lives under `.nimi/spec/**` (`*.authority.yaml` or `*.authority.md` only). Keep derived and local verification output under `.nimi/local/**`; it is never product authority.
- Invoke the pinned project-local CLI as `pnpm exec nimicoding` from the repository root (never a global `nimicoding` binary in `PATH`). Routine implementation against settled contracts needs no authority call; query on demand when editing `.nimi/spec/**` or resolving an authority, ownership, static-dependency, or explicit-link question.
- Before editing authority, running authority or code queries, or adding `@nimi-authority` markers, read `.nimi/methodology/authority-authoring.yaml` on demand for full commands, budgets, boundaries, and examples.
- After editing `.nimi/spec/**`, run `pnpm exec nimicoding authority fmt` on each changed file, then `pnpm exec nimicoding authority check .nimi/spec` on the complete canonical root. Refused, missing, or incomplete results supply no usable context; pause only decisions that depend on them.
<!-- nimicoding:managed:agents:end -->

<!-- nimi-app:managed:start -->
## Nimi App development

- For auditing adaptation feasibility or cost, creating, adapting, upgrading or releasing this App, read [the lifecycle skill](.agents/skills/nimi-app-lifecycle/SKILL.md) and only the relevant scenario. Audit-only requests do not begin implementation; prior reports remain evidence-dependent.
- `nimi.app.yaml` (`schema_version: 2`) is the sole declarative intent file (`carriers`, `locales.en`, `ai_slots`, `remote_access`, `surface_tone`, `storage_policy`, `build`), and `package.json` is the sole version source. Use `@nimiplatform/app-shell` (`<nimi-shell>`, `<nimi-status-pill>`, `<nimi-model-pill slot-id="...">`, `waitForNimiShell()`) and `nimiAppVitePlugin()` from `@nimiplatform/app-tools/vite`. Never import `@nimiplatform/app-shell/runtime` in `web`/`managed-web` carriers or use `<nimi-model-pill slot=...>`.
- Keep App-owned product behavior, Host code, business accounts and non-AI services with this repository. Declare registry versions for `@nimiplatform/sdk` and `@nimiplatform/app-shell`, plus `@nimiplatform/kit` for `native` Electron hosts or optional Kit UI and loopback OpenAI support. Keep the App's ranges when updating App Tools.
- Development and local `pack --target <t> --production` may consume complete local `.tgz` overrides; public `check --production`, `build --production`, `check/pack --storefront --production`, and `web-release` require published registry resolutions. `check` unconditionally verifies installed `node_modules` freshness for all `@nimiplatform/*` dependencies.
- App Tools owns its lifecycle skill, this block, managed release workflows and scaffold lock (for fresh scaffolds); preserve other instructions, product source and licenses. Existing adoption does not create a scaffold lock or redundant `.nimi/*.yaml` files.
- Maintain root `NIMI_APP.md` as the canonical English (`en`) user introduction (purpose, first steps, configuration, data handling, limitations and help) and `NIMI_APP.<lang>.md` for non-`en` locales; `NIMI_APP.en.md`, `metadata.readme` and README fallback are strictly forbidden. Sync never overwrites or recreates user introductions.
- Product-operation guides apply to their specific business tasks; they do not replace the Nimi development boundary.
- Reuse the user's confirmed scope and authorization. Report command checks separately from actual App journeys; unrun relevant paths remain NOT-VERIFIED.
<!-- nimi-app:managed:end -->
