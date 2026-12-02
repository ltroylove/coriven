# Coriven: open work

**Written:** 2026-12-02. **This is the only list of open work.** The backlog, the epic and wave
plans, the master blueprint and the reports written before this date are in `Docs/archive/`, and
whatever was still open in them is here. If something is not in this file, it is not outstanding.

Each item was checked against the code at `origin/development` on 2026-12-02 unless it says
otherwise. Nothing here was checked against the production database or Vercel.

## How this list is used

Doctrine Developer works from GitHub issues, one issue per piece of work. This file is where an
issue comes from: when an item is picked up, it becomes an issue that carries the item's id (for
example `S-1`) in its body, and the item here gets the issue number. An item is deleted from this
file when its pull request merges into `development`.

Each item rests on the plan for picking Coriven back up: `initiatives/coriven/plan.md` in
`ltroylove/doctrine-studio`, with its decisions in `initiatives/coriven/decisions/`. That
repository is private, so every decision an item depends on is stated here as well.

Each item has a kind, which says who can do it:

| Kind | Meaning |
|---|---|
| **code** | A change to `apps/`, `packages/` or the root config, with a test. Developer can do it. |
| **migration** | Needs a file in `supabase/migrations/`. Developer writes it and proves it on the local stack; only the operator applies it to production. |
| **operator** | Done by the operator: production Supabase, Vercel, the tray's local config, the operator's own machine. No automated run holds the credentials. |
| **decision** | The operator decides first. Nothing is built until then. |
| **verify** | Already built. Check that it works, and file a fix only if it does not. |

Paths no automated run changes without the operator: `supabase/migrations/**` (write, never apply
to production), `.env*` (never read or committed), `apps/tray/dist/config.js` (never committed).

## Decisions in force

These constrain the work below. The decision numbers are the Studio plan's.

- **Claude Code becomes a second client of Coriven's tools.** The 26 tools defined in
  `apps/web/src/lib/chat/tools/registry.ts` and run by `executeToolHandler` in `handlers.ts` stay
  as they are; nothing about tasks, reminders or memory is rewritten.
- **The terminal client uses a revocable personal access token** (decision 001), not the tray's
  hourly Supabase session and never the service-role key. Only a hash is stored, with a name, a
  last-used time and a revoked flag. It needs an ADR in this repository that amends ADR-015.
- **One `coriven` package is both the CLI and the MCP server** (decision 002). The MCP tool list
  is built from the same registry the app uses, never a copy, so the registry moves to a shared
  package.
- **Records are written directly; facts are told** (decision 003). Tasks, reminders, goals,
  projects and constraints go through their own tools. Anything about the user, their people or
  their preferences goes through a `tell` route that runs `runSentinel`, so Coriven's own
  extractor decides what to keep.
- **Claude Code reads a capped summary at session start and searches on demand** (decision 004).
  The summary is built from the existing context package plus today's tasks and reminders.
- **No Upstash Redis** (decision 005). The context package lives in `sentinel_context` only.
- **The gate is shared before a second client exists.** The constraint check and audit move into
  one `runTool` function (Phase 2) before any agent route calls a tool, so no write skips the
  check.
- **The in-app chat is docked on the right** (operator, 2026-12-02). Epic 9's left-anchored,
  full-width-when-alone chat is reversed (U-1).
- **Out of scope:** reminders on the phone (push, SMS, email); setting up email and calendar
  through Nango again (the code stays); productization (Epic 8: billing, tiers, the entity cap).
- **The repository is public.** Issues, pull requests, fixtures, test accounts and documents hold
  no facts about anyone's life. Test data is made up.
- **Tests make no live AI calls.**

## Waiting on the operator

| Id | Decision | Why it is open |
|---|---|---|
| **Q-1** | Reuse the linked Supabase project, or create a new one. | The plan assumed the old project was gone. PR #27 found it linked and reachable, with all 30 migrations applied (`supabase migration list --linked`, 2026-12-02). Gates E-1. |
| **Q-2** | Keep the icon rail, or go back to top navigation. | The plan lists the rail as "later, unless use shows a need", but Epic 9's Wave 9.1.1 already built it (`apps/web/src/components/layout/rail.tsx`). Settle it alongside U-1, since both change the shell. |

## Where each item stands

Nothing has been filed as an issue yet. The order follows the plan:

1. **Phase 1 finishes first:** PR #27 (the local stack builds from the migrations, lint runs) and
   this consolidation merge, then the operator creates the project in Doctrine Developer (O-1).
2. **The seam (S-1 to S-8)** comes before the CLI, because the gate has to be shared before a
   second client exists. S-1 first.
3. **Environments (E-1 to E-4)** can run alongside the seam.
4. **The CLI (L-1, L-2)** after S-4 to S-7; then the operator's setup (L-3 to L-5).
5. **The backlog (BL-001, BL-003 to BL-005)** after the seam. They are small and can be undone.
6. **The interface (U-1 to U-6)** last: it can be undone, and nothing else depends on it.
7. **Tester (T-1, T-2)** once E-4 gives it a local app to test.

## Phase 1: the repository is ready for Developer

| Id | Work | Kind |
|---|---|---|
| **O-1** | **Create the project in Doctrine Developer** and let it make the codebase map into `Docs/codebase/`. *Done when:* Developer's conformance check passes at `origin/development` and the map's pull request is merged. | operator |

## Phase 2: the seam

Goal: a second client can call Coriven's tools safely. Plan, Phase 2.

| Id | Work | Kind |
|---|---|---|
| **S-1** | **Pull the gate out of the chat engine.** Today `apps/web/src/lib/chat/engine.ts` loads the constraints (`loadConstraintsForUser`), runs `evaluateConstraint` and calls `executeToolHandler` inline (around lines 430–447). Make one function, `runTool({ userId, name, input, source })`, that loads the constraints, blocks a locked match and warns on an unlocked one, calls `executeToolHandler`, and writes an audit row carrying `source`. The chat engine calls it with `source: 'chat'`; the scheduled jobs call it with their own source. *Done when:* the existing engine tests pass unchanged, and a new test shows a locked constraint blocking a call made outside the chat. | code |
| **S-2** | **Record the source of every write.** Add a `source` column to `audit_log`, and to the tables the UI shows where the column earns its place (at least `tasks`). Values include `chat`, `claude-code` and each scheduled job. *Done when:* the migration builds on the local stack, `runTool` writes it, and the regenerated types include it. | migration, code |
| **S-3** | **Personal access tokens** (decision 001). A token table storing only hashes, with a name, a last-used time and a revoked flag, under row-level security on `user_id`. A Settings panel to create a token (shown once) and revoke one. A new ADR in `Docs/architecture/decisions/` amending ADR-015 for the agent routes; it takes the next free number, ADR-016 at the time of writing (Epic 9 planned an ADR-016 and ADR-017 but never wrote them). *Done when:* a token can be created, used, and revoked, a revoked token gets 401, and no plaintext token is stored. | migration, code |
| **S-4** | **`POST /api/agent/tools/:name`**, authorised by a token, calling `runTool` with `source: 'claude-code'`. `apps/web/src/middleware.ts` lets Bearer calls through only for the routes in `TRAY_API_ROUTES`; the agent routes need the same treatment, so an unauthenticated call gets 401, not a redirect to `/signin`. *Done when:* a test calls a tool with a valid token, a locked constraint blocks it, and a missing or revoked token gets 401. After S-1 and S-3. | code |
| **S-5** | **`POST /api/agent/tell`** (decision 003), authorised by a token, calling `runSentinel(userId, text, 'user')`. `runSentinel` in `apps/web/src/lib/memory/sentinel.ts` returns `void` and swallows every error; change it to return what it saved (entities and facts), so the caller can report back. *Done when:* the route returns what was saved, with the extraction mocked (no live AI). After S-3. | code |
| **S-6** | **`GET /api/agent/context`** (decision 004), authorised by a token: a bounded summary of today's tasks and reminders, active goals, key people and recent facts, built from `sentinel_context` plus a tasks query. *Done when:* the response has a fixed size cap and a test holds it. After S-3. | code |
| **S-7** | **Move the tool registry into a shared package** (decision 002), so the app and the CLI import the same definitions. `packages/types` or a new package. *Done when:* `apps/web` imports the registry from the package, and nothing else defines a tool's schema. | code |
| **S-8** | **Drop Upstash** (decision 005). `getRedisClient()` in `sentinel.ts` already returns `null` when the variables are unset; remove that path, the `@upstash/redis` dependency in `apps/web/package.json`, the Upstash variables in `.env.example`, and the README's Upstash mentions. *Done when:* reads come from `sentinel_context` only and the sentinel tests pass. | code |

## Phase 3: production and local environments

Goal: Coriven runs somewhere real, and somewhere safe for tests. Plan, Phase 3. It can run
alongside Phase 2.

| Id | Work | Kind |
|---|---|---|
| **E-1** | **Production Supabase.** Per Q-1: either confirm the linked project is usable, or create a new one, apply the migrations and enable pgvector. | operator |
| **E-2** | **Vercel.** Set the variables from `.env.example`, minus Upstash and Nango, plus an Anthropic key and `CRON_SECRET`; deploy. *Done when:* the operator signs in on the deployed app and the crons in `vercel.json` show runs. | operator |
| **E-3** | **The tray.** Point `apps/tray/dist/config.js` (never committed) at the production project, sign in, and fire a test reminder. | operator |
| **E-4** | **`npm run dev:local` and `npm run db:local:users`**, modelled on PrepForge's `scripts/local/`. `dev:local` reads the local stack's keys from `supabase status`, refuses any address that is not local, blanks the Anthropic and Nango variables, and serves on a fixed port. `db:local:users` seeds made-up test accounts. Then set `commands.start` in `.doctrine/manifest.json` to `npm run dev:local`. *Done when:* both run against a fresh `npx supabase start`, and a seeded account can sign in. | code |

## Phase 4: the CLI and Claude Code

Goal: "remind me Friday at 3pm to water the plants", said in Claude Code, puts a task and its
reminder in the web UI and the tray fires; Claude Code reads a summary at session start and
searches memory on demand. Plan, Phase 4.

| Id | Work | Kind |
|---|---|---|
| **L-1** | **`packages/cli`, published as the `coriven` bin** (decision 002): one HTTP client and the subcommands `today`, `task add`, `remind`, `tell`, `recall`, `context`, `token set`. Tests run against a stand-in server, not Coriven. After S-4 to S-7. | code |
| **L-2** | **`coriven mcp`**: serves the shared registry over stdio and forwards each call to `/api/agent/tools/:name`. *Done when:* a test lists the tools from the registry and forwards one call to the stand-in server. After L-1. | code |
| **L-3** | **Claude Code setup on the operator's machine**, outside every repository: the token stored outside any repo, `coriven mcp` in the user-level MCP configuration, a `SessionStart` hook running `coriven context` (printing nothing if Coriven cannot be reached), and a line in the user-level instructions saying when to use Coriven. | operator |
| **L-4** | **Split the memories** (decision 003): facts about the operator's life held in Claude Code's memory folders are told to Coriven and removed there; notes on how to work stay. | operator |
| **L-5** | **The end-to-end check:** "remind me…" said in Claude Code shows in the UI and fires in the tray, and a new session's summary includes it. | operator |

## Phase 5: the interface, re-scoped from Epic 9

Epic 9 planned five features. Feature 9.1 shipped in PR #23 (Waves 9.1.1 to 9.1.3): the icon rail,
the chat anchored on the left, one server-persisted conversation (`conversations` table,
migration `20260711173615`), `/chat` and `/today` redirecting to `/`, and approvals moved to an
inline card plus `/activity`. Features 9.2 to 9.5 were never built. The plan keeps some of Epic 9,
changes where the chat sits, and puts the rest off. Plan, Phase 5.

| Id | Work | Kind |
|---|---|---|
| **U-1** | **Dock the chat on the right.** Today `apps/web/src/components/layout/workspace-panel.tsx` puts the chat on the left and widens it to the full width when the panel closes. Make the workspace the main area and the chat a column docked on the right that never moves or goes full width. *Done when:* every route renders with the chat on the right, the conversation survives navigation, and a component test holds the order (no test covers the shell today). Settle Q-2 first. | code |
| **U-2** | **One conversation everywhere.** Built in Wave 9.1.2 (`apps/web/src/components/providers/conversation-provider.tsx`). Check that the docked chat keeps the same conversation across every route and a reload, and that the old local-storage keys are only read once, to migrate. | verify |
| **U-3** | **The overview board as the home screen**: today's tasks, reminders, goals and pending approvals, each card a short working summary with inline actions. Was Epic 9's Wave 9.2.3. | code |
| **U-4** | **Show where each item came from.** Each task and record shows its source (for example "added from Claude Code"), and an activity view lists recent writes from every source. `/activity` today shows only the approval queue's history. After S-2. | code |
| **U-5** | **Designed empty, loading and error states** on every surface and board card. Was part of Wave 9.2.2. | code |
| **U-6** | **Design tokens**: CSS custom properties and a Tailwind theme for colour, type, spacing, radius and motion, with no raw palette values in components. Write the ADR Epic 9 planned for it. Was Wave 9.2.1. | code |

**Later, unless use shows a need.** Recorded so they are not rediscovered as new; not built now.

| Item | Note |
|---|---|
| The icon rail | Already built; whether it stays is Q-2. |
| `⌘K` command palette and shortcut map | Epic 9's Feature 9.3. |
| A WCAG 2.1 AA audit as its own piece of work | Epic 9's Wave 9.5.2. New work should still meet AA as it is built. |
| Responsive breakpoints | Epic 9's Wave 9.5.1. |
| Tool-card deep links and proactive output posted in chat | Epic 9's Feature 9.4. |

## Phase 6: Tester for Coriven

| Id | Work | Kind |
|---|---|---|
| **T-1** | **A Doctrine Tester project** against `npm run dev:local` (E-4), with saved logins for the roles that exist: a visitor and a signed-in user. Coriven has no admin role: no role or admin column exists in `supabase/migrations/` (checked 2026-12-02). | operator |
| **T-2** | **Turn on Tester's Sentinel step for Coriven** once Tester's Assess step has landed. | operator |

## The backlog

These keep their old ids. After the seam.

| Id | Work | Kind |
|---|---|---|
| **BL-001** | **Check both context modes work.** The toggle was built (commit `f3f2add`): `profiles.sentinel_mode` (migration `20260708230000`) switches between `async` (the default: the context package is built in the background after a reply) and `sync` (built before each reply). Check both values produce a context package, with the extraction mocked. | verify |
| **BL-003** | **The assistant knows its own product.** When asked "what can you do?" or "what is a constraint?", it should answer from accurate product knowledge, not guess. Start with a static "About Coriven" block in the chat system prompt; move to a help tool or retrieval only if the token cost shows. A prompt change, cheap to undo. | code |
| **BL-004** | **Check times follow the profile's timezone.** Built (commit `9f831c4`): `profiles.timezone` (migration `20260702000001`, default `America/Chicago`). Check that reminders, briefing times and every displayed time use the profile's timezone, and that a time typed in chat ("5pm") is stored as the right UTC instant. The reminders depend on it. | verify |
| **BL-005** | **General conversation without deflecting.** The assistant answers off-topic questions instead of replying that it only does tasks, reminders and goals. Revise the system prompt's scoping; keep it grounded in what it knows (BL-003). A prompt change, cheap to undo. | code |

BL-002, the interface overhaul, became Epic 9 and is now Phase 5 above.

## What stays live beside this file

| Path | What it is |
|---|---|
| `Docs/architecture/_main/` | Vision, plan, requirements, architecture and UX documents from June and July 2026. History of intent, not a plan: where they disagree with this file, this file wins. |
| `Docs/architecture/decisions/` | ADR-007 to ADR-015. ADR-001 to ADR-006 are inside `04-Architecture.md`. |
| `Docs/implementation/runbooks/nango-setup.md` | Setting up Nango, for when email and calendar come back. |
| `Docs/setup/cloud-services-setup.md` | Setting up the external services. Its Upstash section is out of date (decision 005). |
| `Docs/archive/` | Everything superseded; see its README. |
