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

Every item names what it rests on. "Plan" is the plan for picking Coriven back up,
`initiatives/coriven/plan.md` in `ltroylove/doctrine-studio`; "decision 001" to "decision 006" are
in that plan's `decisions/` folder. That repository is private, so each decision is stated under
**Decisions in force** below, and nothing here needs it to be read.

Each item has a kind, which says who can do it:

| Kind | Meaning |
|---|---|
| **code** | A change to `apps/`, `packages/` or the root config, with a test. Developer can do it. |
| **migration** | Needs a file in `supabase/migrations/`. Developer writes it and proves it on the local stack; only the operator applies it to production. |
| **operator** | Done by the operator: production Supabase, Vercel, the tray's local config, the operator's own machine. No automated run holds the credentials. |
| **decision** | The operator decides first. Nothing is built until then. |
| **verify** | Already built. Check that it works; the result is recorded on the issue, and a fix is filed only if it fails. |

Paths no automated run changes without the operator: `supabase/migrations/**` (written, never
applied to production), every `.env*` file except the committed template `.env.example` (never
read or committed), and `apps/tray/dist/config.js` (never committed).

## Decisions in force

These constrain the work below.

- **Claude Code becomes a second client of Coriven's tools.** The 26 tools defined in
  `apps/web/src/lib/chat/tools/registry.ts` and run by `executeToolHandler` in `handlers.ts` stay
  as they are; nothing about tasks, reminders or memory is rewritten.
- **Decision 001: the terminal client uses a revocable personal access token**, not the tray's
  hourly Supabase session and never the service-role key. Only a hash is stored, with a name, a
  last-used time and a revoked flag. It needs an ADR in this repository that amends ADR-015.
- **Decision 002: one `coriven` package is both the CLI and the MCP server.** The MCP tool list is
  built from the same registry the app uses, never a copy, so the registry moves to a shared
  package.
- **Decision 003: records are written directly; facts are told.** Tasks, reminders, goals,
  projects and constraints go through their own tools. Anything about the user, their people or
  their preferences goes through a `tell` route that runs `runSentinel`, so Coriven's own
  extractor decides what to keep.
- **Decision 004: Claude Code reads a capped summary at session start and searches on demand.**
  The summary is built from the existing context package plus today's tasks and reminders.
- **Decision 005: no Upstash Redis.** The context package lives in `sentinel_context` only.
- **Decision 006: memory embeddings come from Gemini, not OpenAI.**
  - The model is `gemini-embedding-2` at 1536 dimensions, so `memories.embedding` keeps its
    `vector(1536)` type.
  - A stored memory is embedded as `title: none | text: {content}`, and a search query as
    `task: search result | query: {content}`. These are Google's documented retrieval prefixes;
    this model takes no `taskType`.
  - `GEMINI_API_KEY` replaces `OPENAI_API_KEY`.
  - Every stored memory is re-embedded once, because vectors from two models can't be compared.
- **The gate is shared before a second client exists** (plan, "The order, and why"). The
  constraint check and audit move into one `runTool` function before any agent route calls a
  tool, so no write skips the check.
- **The in-app chat is docked on the right** (operator, 2026-12-02; plan, Phase 5). Epic 9's
  left-anchored chat, which widens to the full width when the panel closes, is reversed (U-1).
- **Out of scope:** reminders on the phone (push, SMS, email); setting up email and calendar
  through Nango again (the code stays); productization (Epic 8: billing, tiers, the entity cap).
- **The repository is public.** Issues, pull requests, fixtures, test accounts and documents hold
  no facts about anyone's life. Test data is made up.
- **Tests make no live AI calls.**

## Waiting on the operator

| Id | Decision | Why it is open |
|---|---|---|
| ~~Q-1~~ | **Settled (operator, 2026-12-02): reuse the linked project.** | It was paused, not deleted, and the operator restored it. Its data is kept, and all 30 migrations are applied. |
| ~~Q-2~~ | **Settled (operator, 2026-12-02): keep the icon rail, with the chat docked on the right.** | The rail (Wave 9.1.1, `apps/web/src/components/layout/rail.tsx`) stays on the far left, the workspace sits in the middle, and the chat sits on the right. See U-1. |

Nothing is waiting on the operator now.

## Where each item stands

Nothing has been filed as an issue yet. The order follows the plan:

1. **Phase 1 finishes first.** The branches are in sync and the local stack builds from the
   migrations (PR #27). After this consolidation merges, the operator creates the project in
   Doctrine Developer (O-1).
2. **The seam (S-1 to S-9)** comes before the CLI, because the gate has to be shared before a
   second client exists. S-1 first.
3. **Environments (E-1 to E-4)** can run alongside the seam.
4. **The CLI (L-1, L-2)** after S-4 to S-7; then the operator's setup (L-3 to L-5).
5. **The backlog (BL-001, BL-003 to BL-005)** after the seam. They are small and can be undone.
6. **The interface (U-1 to U-6)** last: it can be undone, and nothing else depends on it.
7. **Tester (T-1, T-2)** once E-4 gives it a local app to test.

## Phase 1: the repository is ready for Developer

### O-1. Create the project in Doctrine Developer (operator)

- **What:** create the project in Doctrine Developer and let it make the codebase map into
  `Docs/codebase/`.
- **Why:** Developer builds Phases 2, 4, 5 and 6 from issues, and needs the project and its map
  first.
- **Rests on:** plan, Phase 1 step 5.
- **Done when:** Developer's conformance check passes at `origin/development`, and the map's pull
  request is merged.

## Phase 2: the seam

Goal: a second client can call Coriven's tools safely.

### S-1. Pull the gate out of the chat engine (code)

- **What:** today `apps/web/src/lib/chat/engine.ts` loads the constraints
  (`loadConstraintsForUser`), runs `evaluateConstraint` and calls `executeToolHandler` inline
  (around lines 430–447). Make one function, `runTool({ userId, name, input, source })`, that
  loads the constraints, blocks a locked match and warns on an unlocked one, calls
  `executeToolHandler`, and writes an audit row carrying `source`. The chat engine calls it with
  `source: 'chat'`; the scheduled jobs call it with their own source.
- **Why:** a second client must not be able to write without the constraint check (ADR-007) and
  the audit (ADR-009).
- **Rests on:** plan, Phase 2 step 1.
- **Done when:** the existing engine tests pass unchanged, and a new test shows a locked constraint
  blocking a call made outside the chat.

### S-2. Record the source of every write (migration, code)

- **What:** add a `source` column to `audit_log`, and to `tasks`, which U-4 shows. Values include
  `chat`, `claude-code` and each scheduled job. Other tables get it when the UI shows their source.
- **Why:** the operator should be able to tell what Claude Code added from what the chat or a job
  added.
- **Rests on:** plan, Phase 2 step 2.
- **Done when:** the migration builds on the local stack, `runTool` writes the source, and the
  regenerated types include it. After S-1.

### S-3. Personal access tokens (migration, code)

- **What:** a token table storing only hashes, with a name, a last-used time and a revoked flag,
  under row-level security on `user_id`. A Settings panel to create a token (shown once) and to
  revoke one. A new ADR in `Docs/architecture/decisions/` amending ADR-015 for the agent routes;
  it takes the next free number, ADR-016 at the time of writing (Epic 9 planned an ADR-016 and
  ADR-017 but never wrote them).
- **Why:** the terminal client needs a credential that does not expire every hour and can be
  revoked if it leaks.
- **Rests on:** plan, Phase 2 step 3; decision 001.
- **Done when:** a token can be created, used and revoked; a revoked token gets 401; no plaintext
  token is stored; the ADR is merged.

### S-4. The tool route (code)

- **What:** `POST /api/agent/tools/:name`, authorised by a token, calling `runTool` with
  `source: 'claude-code'`. `apps/web/src/middleware.ts` lets Bearer calls through only for the
  routes in `TRAY_API_ROUTES`; the agent routes need the same treatment, so an unauthenticated
  call gets 401, not a redirect to `/signin`.
- **Why:** this is how the CLI and the MCP server call Coriven's tools.
- **Rests on:** plan, Phase 2 step 4; decisions 001 and 002.
- **Done when:** a test calls a tool with a valid token, a locked constraint blocks it, and a
  missing or revoked token gets 401. After S-1 and S-3.

### S-5. The tell route (code)

- **What:** `POST /api/agent/tell`, authorised by a token, calling `runSentinel(userId, text,
  'user')`. `runSentinel` in `apps/web/src/lib/memory/sentinel.ts` returns `void` and swallows
  every error; change it to return what it saved (entities and facts).
- **Why:** facts about the user go through Coriven's own extractor, and Claude Code needs to
  report back what was kept.
- **Rests on:** plan, Phase 2 step 4; decision 003.
- **Done when:** the route returns what was saved, in a test with the extraction mocked. After
  S-3.

### S-6. The context route (code)

- **What:** `GET /api/agent/context`, authorised by a token: a bounded summary of today's tasks and
  reminders, active goals, key people and recent facts, built from `sentinel_context` plus a tasks
  query.
- **Why:** Claude Code starts each session knowing what is on the user's plate, without asking.
- **Rests on:** plan, Phase 2 step 4; decision 004.
- **Done when:** the response has a fixed size cap and a test holds it. After S-3.

### S-7. The tool registry in a shared package (code)

- **What:** move the registry into `packages/types` or a new package, so the app and the CLI import
  the same definitions.
- **Why:** the MCP server's schemas must never drift from the app's.
- **Rests on:** plan, Phase 2 step 5; decision 002.
- **Done when:** `apps/web` imports the registry from the package, and nothing else defines a
  tool's schema.

### S-8. Drop Upstash (code)

- **What:** `getRedisClient()` in `sentinel.ts` already returns `null` when the variables are
  unset. Remove that path, the `@upstash/redis` dependency in `apps/web/package.json`, the Upstash
  variables in `.env.example`, and the README's Upstash mentions.
- **Why:** one fewer service to set up and to fail, for a read that a single Postgres row serves.
- **Rests on:** plan, Phase 2 step 6; decision 005.
- **Done when:** reads come from `sentinel_context` only, and the sentinel tests pass.

### S-9. Gemini embeddings, and re-embedding existing memories (code, then operator)

- **What:**
  - Rewrite `apps/web/src/lib/memory/embedding.ts` on `@google/genai`:
    - `new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })`;
    - `ai.models.embedContent({ model: 'gemini-embedding-2', contents, config: { outputDimensionality: 1536 } })`;
    - the read throws an `EmbeddingError` when the key is unset, as today.
  - Keep two entry points, one per prefix:
    - embedding a stored memory: `title: none | text: {content}`;
    - embedding a search query: `task: search result | query: {content}`.

    Every caller uses the right one, and none sends `taskType`.
  - The model auto-normalizes truncated output, so no normalization step is needed.
  - Remove the `openai` dependency and `OPENAI_API_KEY`, and add `GEMINI_API_KEY` to `.env.example`.
  - Add `scripts/reembed-memories.ts`:
    - pages through `memories` in batches;
    - writes only `embedding`, by `id`;
    - dry run by default; `--apply` to write;
    - prints counts and failures.
  - Re-check the similarity threshold that callers pass to `match_memories` against the new
    vectors, and say in the change what it is and why.
- **Why:** decision 006. One fewer AI provider. Vectors from OpenAI and Gemini are not comparable,
  so the switch and the re-embed must land together. Memory search returns nonsense between them.
- **Rests on:** plan, Phase 2 step 7; decision 006.
- **Done when:**
  - The embedding tests use a stand-in client (no live calls) and pin the model, the dimension and
    both prefixes.
  - `git grep -n "openai" -- apps packages` finds nothing.
  - The re-embed script's dry run works on the local stack.
- **Then the operator:** sets `GEMINI_API_KEY` on Vercel, runs the re-embed against production
  (dry run first), and checks a few known memory searches before and after.

## Phase 3: production and local environments

Goal: Coriven runs somewhere real, and somewhere safe for tests. It can run alongside Phase 2.

### E-1. Production Supabase (operator)

- **What:** the linked project is reused (Q-1). Confirm it is usable: the operator signs in, and new
  migrations are applied there only by the operator.
- **Why:** the deployed app and the tray need a database.
- **Rests on:** plan, Phase 3 step 1.
- **Done when:** the operator can sign in against it and `supabase migration list` shows all
  migrations applied.

### E-2. Vercel (operator)

- **What:** set the variables from `.env.example`, minus Upstash and Nango. That includes an
  Anthropic key, `GEMINI_API_KEY` for memory embeddings (decision 006; no OpenAI key) and
  `CRON_SECRET`. Then deploy.
- **Why:** reminders and briefings depend on the crons in `vercel.json` running.
- **Rests on:** plan, Phase 3 step 2.
- **Done when:** the operator signs in on the deployed app, and the crons show runs in Vercel.

### E-3. The tray (operator)

- **What:** point `apps/tray/dist/config.js` (never committed) at the production project and sign
  in.
- **Why:** the tray is how reminders arrive.
- **Rests on:** plan, Phase 3 step 3.
- **Done when:** a test reminder fires in the tray.

### E-4. `npm run dev:local` and `npm run db:local:users` (code)

- **What:** modelled on PrepForge's `scripts/local/`. `dev:local` reads the local stack's keys from
  `supabase status`, refuses any address that is not local, blanks the Anthropic and Nango
  variables, and serves on port **3200**. `db:local:users` seeds made-up test accounts. Then set
  `commands.start` in `.doctrine/manifest.json` to `npm run dev:local`.
  - **Ports**, from the ports schedule (Coriven is index 2): 3200 is the test slot
    (`dev:local`, where Tester's environment points), `npm run dev` moves from Next's default 3000
    to **3201**, a local production build (`next build`, then `next start`) uses **3202**, and a
    Playwright `webServer`, if a suite ever starts its own, uses **3203**. The Supabase stack keeps
    54420–54429.
  - **`supabase/config.toml`:** set `[auth] site_url` and `additional_redirect_urls` to
    `http://127.0.0.1:3200` (today `http://127.0.0.1:3000` and `https://127.0.0.1:3000`), and
    `[edge_runtime] inspector_port` to **54428** (today 8083, which clashes with another project's
    local stack).
- **Why:** Developer and Tester need the app running against a database where a mistake costs
  nothing, on ports no other local app claims.
- **Rests on:** plan, Phase 3 step 4; the ports schedule in `ltroylove/doctrine-studio`
  (`docs/ports_schedule/ports.md`).
- **Done when:** both run against a fresh `npx supabase start`, a seeded account can sign in at
  `http://127.0.0.1:3200`, pointing `dev:local` at a non-local address fails, `npm run dev` serves
  on 3201, and the three `config.toml` values above are set.

## Phase 4: the CLI and Claude Code

Goal: "remind me Friday at 3pm to water the plants", said in Claude Code, puts a task and its
reminder in the web UI and the tray fires; Claude Code reads a summary at session start and
searches memory on demand.

### L-1. `packages/cli`, the `coriven` bin (code)

- **What:** one HTTP client and the subcommands `today`, `task add`, `remind`, `tell`, `recall`,
  `context`, `token set`.
- **Why:** a terminal tool for the operator, and a way to check a call by hand.
- **Rests on:** plan, Phase 4 step 1; decision 002.
- **Done when:** each subcommand has a test against a stand-in server (never Coriven itself). After
  S-4 to S-7.

### L-2. `coriven mcp` (code)

- **What:** serves the shared registry over stdio and forwards each call to
  `/api/agent/tools/:name`.
- **Why:** Claude Code gets exact tool schemas, with no drift from the app.
- **Rests on:** plan, Phase 4 step 1; decision 002.
- **Done when:** a test lists the tools from the registry and forwards one call to the stand-in
  server. After L-1.

### L-3. Claude Code setup on the operator's machine (operator)

- **What:** outside every repository: the token stored outside any repo, `coriven mcp` in the
  user-level MCP configuration, a `SessionStart` hook running `coriven context` (printing nothing
  if Coriven cannot be reached), and a line in the user-level instructions saying when to use
  Coriven.
- **Why:** Coriven is to be available in every Claude Code session, in every project.
- **Rests on:** plan, Phase 4 step 2; decisions 002 and 004.
- **Done when:** a new Claude Code session in any project shows the summary and lists Coriven's
  tools.

### L-4. Split the memories (operator)

- **What:** facts about the operator's life held in Claude Code's own memory folders are told to
  Coriven and removed there; notes on how to work stay.
- **Why:** one place holds facts about the user, and Coriven decides what to keep.
- **Rests on:** plan, Phase 4 step 3; decision 003.
- **Done when:** Claude Code's memory folders hold only how-to-work notes.

### L-5. The end-to-end check (operator)

- **What:** "remind me…" said in Claude Code.
- **Why:** it proves the brief's first two done-means together.
- **Rests on:** plan, Phase 4 step 4.
- **Done when:** the reminder shows in the UI with its source, fires in the tray, and a new
  session's summary includes it.

## Phase 5: the interface, re-scoped from Epic 9

Epic 9 planned five features. Feature 9.1 shipped in PR #23 (Waves 9.1.1 to 9.1.3): the icon rail,
the chat anchored on the left, one server-persisted conversation (`conversations` table, migration
`20260711173615`), `/chat` and `/today` redirecting to `/`, and approvals moved to an inline card
plus `/activity`. Features 9.2 to 9.5 were never built. The plan keeps some of Epic 9, changes
where the chat sits, and puts the rest off. Epic 9 was right about the friction; most talking now
happens in Claude Code, so the fix is smaller.

### U-1. Dock the chat on the right (code)

- **What:** today `apps/web/src/components/layout/workspace-panel.tsx` puts the chat on the left and
  widens it to the full width when the panel closes. Change the layout, from left to right, to:
  - the icon rail, kept as it is (Q-2);
  - the workspace as the main area;
  - the chat as a column docked on the right, which never moves or goes full width.
- **Why:** the operator's decision of 2026-12-02. The web UI is now the place to look at things,
  with the chat beside it, not the main way of talking to Coriven.
- **Rests on:** plan, Phase 5 ("Change"); brief, done-means 6; Q-2.
- **Done when:** every route renders as rail, then workspace, then chat, the conversation survives
  navigation, and a component test holds the order (no test covers the shell today).

### U-2. One conversation everywhere (verify)

- **What:** built in Wave 9.1.2 (`apps/web/src/components/providers/conversation-provider.tsx`).
  Check that the docked chat keeps the same conversation across every route and a reload, and that
  the old local-storage keys are only read once, to migrate.
- **Why:** Epic 9 found the dock and the Chat tab holding two different conversations.
- **Rests on:** plan, Phase 5 ("Keep").
- **Done when:** checked, with the result recorded on the issue; a fix is filed only if it fails.

### U-3. The overview board as the home screen (code)

- **What:** today's tasks, reminders, goals and pending approvals, each card a short working
  summary with inline actions. Was Epic 9's Wave 9.2.3.
- **Why:** opening the app should show the state of the day with no navigation.
- **Rests on:** plan, Phase 5 ("Keep").
- **Done when:** `/` renders the board beside the chat, each card has a test, and a card's inline
  action changes the record.

### U-4. Show where each item came from (code)

- **What:** each task shows its source (for example "added from Claude Code"), and an activity view
  lists recent writes from every source. `/activity` today shows only the approval queue's history.
- **Why:** with two clients writing, the operator needs to see which one did what.
- **Rests on:** plan, Phase 5 ("Add"); brief, done-means 4. After S-2.
- **Done when:** a task written through the agent route shows its source in the UI, and the
  activity view lists it.

### U-5. Designed empty, loading and error states (code)

- **What:** on every surface and board card. Was part of Wave 9.2.2.
- **Why:** a new or quiet account should see what to do, not a blank panel.
- **Rests on:** plan, Phase 5 ("Keep").
- **Done when:** each surface renders all three states, and a test covers each.

### U-6. Design tokens (code)

- **What:** CSS custom properties and a Tailwind theme for colour, type, spacing, radius and motion,
  with no raw palette values in components, and the ADR Epic 9 planned for it. Was Wave 9.2.1.
- **Why:** one source of visual truth, which makes later visual work a change of tokens.
- **Rests on:** plan, Phase 5 ("Keep").
- **Done when:** the tokens are defined, the components use them, and a check finds no raw palette
  values in components.

**Later, unless use shows a need.** Recorded so they are not rediscovered as new; not built now
(plan, Phase 5, "Later").

| Item | Note |
|---|---|
| `⌘K` command palette and shortcut map | Epic 9's Feature 9.3. |
| A WCAG 2.1 AA audit as its own piece of work | Epic 9's Wave 9.5.2. New work should still meet AA as it is built. |
| Responsive breakpoints | Epic 9's Wave 9.5.1. |
| Tool-card deep links and proactive output posted in chat | Epic 9's Feature 9.4. |

## Phase 6: Tester for Coriven

### T-1. A Doctrine Tester project (operator)

- **What:** a Tester project against `npm run dev:local`, with saved logins for the roles that
  exist: a visitor and a signed-in user. Coriven has no admin role: no role or admin column exists
  in `supabase/migrations/` (checked 2026-12-02).
- **Why:** Tester tests Developer's pull requests against the local stack.
- **Rests on:** plan, Phase 6. After E-4.
- **Done when:** Tester runs against a pull request and reports.

### T-2. Tester's Sentinel step for Coriven (operator)

- **What:** turn on Tester's Sentinel step for Coriven.
- **Why:** it depends on Tester's Assess step, which had not landed on 2026-12-02.
- **Rests on:** plan, Phase 6.
- **Done when:** the step is on for Coriven and has run once on a pull request.

## The backlog

These keep their old ids. After the seam.

### BL-001. Check both context modes work (verify)

- **What:** the toggle was built (commit `f3f2add`). `profiles.sentinel_mode` (migration
  `20260708230000`) is `async` (the default: the context package is built in the background after a
  reply) or `sync` (built before each reply). Check that both values produce a context package,
  with the extraction mocked.
- **Why:** the backlog asked for both modes so latency could be weighed against freshness; S-8
  changes the read path they share.
- **Rests on:** plan, "The backlog's other items".
- **Done when:** checked, with the result recorded on the issue; a fix is filed only if it fails.

### BL-003. The assistant knows its own product (code)

- **What:** when asked "what can you do?" or "what is a constraint?", the assistant answers from
  accurate product knowledge, not a guess. Start with a static "About Coriven" block in the chat
  system prompt; move to a help tool or retrieval only if the token cost shows.
- **Why:** an assistant that does not know its own app loses trust on everything else.
- **Rests on:** plan, "The backlog's other items". A prompt change, cheap to undo.
- **Done when:** a test holds the block in the system prompt, and the block matches the 26 tools
  and the current navigation.

### BL-004. Check times follow the profile's timezone (verify)

- **What:** built (commit `9f831c4`): `profiles.timezone` (migration `20260702000001`, default
  `America/Chicago`). Check that reminders, briefing times and every displayed time use the
  profile's timezone, and that a time typed in chat ("5pm") is stored as the right UTC instant.
- **Why:** the reminders depend on it.
- **Rests on:** plan, "The backlog's other items".
- **Done when:** checked, with the result recorded on the issue; a fix is filed only if it fails.

### BL-005. General conversation without deflecting (code)

- **What:** the assistant answers off-topic questions instead of replying that it only does tasks,
  reminders and goals. Revise the system prompt's scoping; keep it grounded in what it knows
  (BL-003).
- **Why:** a canned deflection makes the assistant feel rigid.
- **Rests on:** plan, "The backlog's other items". A prompt change, cheap to undo.
- **Done when:** the prompt no longer instructs a scope refusal, and a test holds that.

BL-002, the interface overhaul, became Epic 9 and is now Phase 5 above.

## What stays live beside this file

| Path | What it is |
|---|---|
| `Docs/architecture/_main/` | Vision, plan, requirements, architecture and UX documents from June and July 2026. History of intent, not a plan: where they disagree with this file, this file wins. |
| `Docs/architecture/decisions/` | ADR-007 to ADR-015. ADR-001 to ADR-006 are inside `04-Architecture.md`. |
| `Docs/implementation/runbooks/nango-setup.md` | Setting up Nango, for when email and calendar come back. |
| `Docs/setup/cloud-services-setup.md` | Setting up the external services. Its Upstash section is out of date (decision 005). |
| `Docs/archive/` | Everything superseded; see its README. |
