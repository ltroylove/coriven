# Coriven: open work

**Rewritten:** 2026-12-04, for the local-first rebuild (ADR-017). **This is the only list of open
work.** The cloud-era list of 2026-12-02 is in git history. Its seam work (S-1 to S-9, PRs #42 to
#52) was done. Its hosting work (E-1 to E-3) was cancelled when the hosted app was taken down.

## How this list is used

Doctrine Developer works from GitHub issues, one issue per piece of work. This file is where an
issue comes from.
- When an item is picked up, it becomes an issue that carries the item's id (for example `A-1`) in
  its body, and the item here gets the issue number.
- An item is deleted from this file when its pull request merges into `development`.

Every item names what it rests on. "Plan" is the plan for Coriven, `initiatives/coriven/plan.md` in
`ltroylove/doctrine-studio`, and "decision 001" to "decision 008" are in that plan's `decisions/`
folder. That repository is private, so each decision is stated under **Decisions in force** below,
and nothing here needs it to be read.

Each item has a kind, which says who can do it:

| Kind | Meaning |
|---|---|
| **code** | A change to `apps/`, `packages/` or the root config, with a test. Developer can do it. |
| **operator** | Done by the operator on their own machine: keys, the tray's local config, Claude Code's user-level setup. No automated run holds the credentials. |
| **verify** | Already built. Check that it works; the result is recorded on the issue, and a fix is filed only if it fails. |

## Decisions in force

- **Decision 007, ADR-017: local-first and single-user.**
  - One service on the owner's PC, bound to `127.0.0.1`.
  - A browser UI, the tray as the notifier, and Claude Code as the main client.
  - No `user_id`, no row-level security and no sign-in.
  - Nothing is hosted.
- **Decision 008, ADR-017: SQLite through `better-sqlite3`, with `sqlite-vec` 0.1.9** pinned to that
  exact version.
  - Embeddings are float32 BLOBs, searched by brute-force cosine distance.
  - One vectors module normalises each vector and rejects non-finite values and wrong lengths
    (sqlite-vec #324 and #325). It is the only caller of sqlite-vec, and it has a tested JavaScript
    fallback.
  - `node:sqlite` is not used on Node 22.15.1.
- **The plan's technical choices** (ADR-017):
  - a new `apps/local` workspace, with `apps/web` kept as the reference;
  - Next.js on `127.0.0.1`, and a separate scheduler process, sharing the database in WAL mode;
  - plain `better-sqlite3` behind one typed module per group of tables;
  - migrations at startup, with a backup before each;
  - files in `%APPDATA%\coriven\`.
- **Guarding localhost:**
  - a `Host` check against DNS rebinding;
  - a same-`Origin` check, with no CORS;
  - `Authorization: Bearer cvn_…` from the CLI, the MCP server and the tray.

  The browser page has no sign-in.
- **The agent API contract is fixed.** `POST /api/agent/tools/:name` → `{content, is_error}`.
  `POST /api/agent/tell` `{text}` → `{entities, facts, failed}`. `GET /api/agent/context` → text, or
  JSON with `?format=json`. `apps/local` keeps these shapes exactly, so `packages/cli` works against
  it.
- **Decision 001 (ADR-016): a revocable personal access token** for every client other than the
  browser page. Only a hash is stored, with a name, a last-used time and a revoked flag.
- **Decision 002: one `coriven` package is both the CLI and the MCP server.** Its tool list comes
  from the shared registry in `packages/types`, never a copy.
- **Decision 003: records are written directly; facts are told.**
  - Tasks, reminders, goals and constraints go through their own tools.
  - Facts about the owner go through `tell`, which runs the Sentinel.
- **Decision 004: Claude Code reads a capped summary at session start, and searches on demand.**
- **Decision 006: embeddings come from Gemini** (`gemini-embedding-2`, 1536 dimensions).
  - Stored text is embedded as `title: none | text: {content}`, and a query as
    `task: search result | query: {content}`.
  - Every vector is normalised before use (decision 008).
- **Ports:**
  - 3200 is `dev:local` on a throwaway database (Tester);
  - 3201 is `next dev`;
  - 3202 is the daily instance;
  - 3203 is a Playwright `webServer`.

  Port 3000 is no app's.
- **The in-app chat is docked on the right** (operator, 2026-12-02).
- **Out of scope until use shows a need:**
  - phone delivery;
  - email and calendar (Nango);
  - briefings, patterns, the weekly review, meeting prep and follow-up detection;
  - Stripe and the entity cap.
- **The repository is public.** Test data is made up.
- **Tests make no live AI calls**, and never touch `%APPDATA%\coriven\`.

## Waiting on the operator

| Id | What | Why |
|---|---|---|
| O-1 | Pause, then delete, the Supabase project | The hosted Vercel project was removed on 2026-12-04. The Supabase project is paused next, and deleted once A-3 works. |
| O-2 | Rotate the Anthropic and Gemini keys | They were stored on the removed host. The new ones go in `%APPDATA%\coriven\config.json`. |
| O-3 | Whether a backup copy leaves the PC, and where | An off-machine copy is a hosted copy (decision 007). Needed before B-3. |

## Where each item stands

1. **In flight:** L-1 (#53) and L-2 (#54), the CLI and the MCP server. They target the fixed agent
   contract and a configurable base URL, so they carry on unchanged.
2. **The first slice (A-1 to A-4)** next, in order: "remind me", end to end, on the new app.
   Nothing else is built until it works on the operator's PC.
3. **Memory (M-1 to M-3)** after the slice.
4. **The Claude Code setup (L-3 to L-5)**: the operator's, after A-3. The memory split (L-4) waits
   for M-2.
5. **Running daily and the UI (B-1 to B-3, U-1 to U-5)**: coarse until the slice has been used.
6. **Retiring the old app (R-1) and Tester (T-1, T-2)** last.

## Phase 2: the first slice, "remind me" end to end

Goal: "remind me Friday at 3pm to water the plants", said through the CLI or Claude Code, creates a
task and its reminder in `apps/local`, shows on a page with its source, and fires in the tray. A
locked constraint blocks it. The data is one file outside the repository, and a backup of it
restores.

### A-1. The store (code)

- **What:** `apps/local` as a new workspace, with a `db` module.
  - `better-sqlite3` 13.x opens the database in WAL mode, with `cache_size` and `mmap_size` set.
  - The path comes from config: `%APPDATA%\coriven\coriven.db` by default. Tests pass an in-memory
    database or a file under the OS temp folder.
  - **The migration runner:**
    - applies numbered `.sql` files from `apps/local/migrations/` in order;
    - records them in a migrations table;
    - before each pending migration, copies the database with `db.backup()` to a timestamped file in
      the backups folder.
  - **The first migration** creates tables for:
    - tasks (with `source`);
    - reminders (a separate table, as ADR-004);
    - constraints;
    - the audit log (with `source`);
    - tokens (hash, name, last used, revoked).
  - Use `TEXT` ids (`crypto.randomUUID()`), ISO-8601 UTC `TEXT` times, and `CHECK` constraints where
    `apps/web` used enums. There is no `user_id`.
  - **The vectors module** (decision 008):
    - `toBlob(vector)` normalises to unit length, rejects any non-finite value or wrong length, and
      returns a float32 BLOB;
    - `search(db, table, query, {k, where})` uses `vec_distance_cosine`, with a JavaScript
      dot-product fallback behind one switch;
    - `sqlite-vec` is pinned to exactly `0.1.9`.
- **Why:** everything else stands on it. It is also where the riskiest parts live: the native addon on
  Windows, the backups, and the sqlite-vec guards.
- **Rests on:** plan, Phase 2 item 1; decisions 007 and 008.
- **Done when:**
  - tests on throwaway databases show:
    - migrations apply once, and in order;
    - a backup file is written before a migration, and restoring it gives back the data;
    - the vectors module rejects NaN, Infinity, an all-zero vector and a wrong length;
    - sqlite-vec and the fallback return the same top-k.
  - `npm ci` from clean installs `better-sqlite3` from its prebuilt binary on Windows.

### A-2. The service shell (code)

- **What:** the Next.js app in `apps/local`, on `127.0.0.1`.
  - **The guards, in middleware:**
    - refuse any `Host` other than `127.0.0.1:<port>` or `localhost:<port>`;
    - refuse a request carrying an `Origin` that is not the service's own;
    - send no CORS headers;
    - the agent and tray routes require a valid, unrevoked `cvn_` token;
    - the page and its own same-origin requests need none.
  - **`runTool({ name, input, source })`**, borrowed from `apps/web`, without the user: it loads the
    constraints, blocks a locked match (ADR-007), runs the handler, and writes the audit row with its
    `source`.
  - **The task and reminder tools** from the shared registry (`create_task` with reminders, and the
    reminder tools), on SQLite.
  - **The three agent routes, keeping the fixed contract:**
    - `tools/:name` runs `runTool` with `source: 'claude-code'`;
    - `tell` returns `{entities: [], facts: [], failed: []}` until M-2;
    - `context` holds today's tasks and reminders only, until M-3.
  - **Token commands** for the operator: `npm run token:create -- <name>` prints a token once, and
    `token:revoke`.
  - **A minimal page** at `/`: today's tasks and due reminders, each with its source.
  - **Scripts:** `dev` on 3201, and `start` on 3202, both with `-H 127.0.0.1`.
- **Why:** the CLI and Claude Code need the agent routes; the gate and the audit hold for every write.
- **Rests on:** plan, Phase 2 item 2; decisions 001, 003 and 007; ADR-007; ADR-009.
- **Done when:**
  - tests show a wrong `Host`, a foreign `Origin`, a missing token and a revoked token each refused;
  - a locked constraint blocks a tool call, and the audit row records `source`;
  - the native addon loads under both `next dev --turbopack` and `next start`.

  After A-1.

### A-3. The scheduler and the tray (code)

- **What:**
  - **A small Node process in `apps/local`** that opens the same database. Once a minute it finds
    reminders that are due and not dismissed or snoozed.
  - **A due-reminders route** for the tray, shaped like `apps/web`'s `GET /api/tasks/due`, behind the
    token, plus the snooze and dismiss actions.
  - **The tray** (`apps/tray`):
    - polls that route with a token held in the OS secure store;
    - drops its Supabase client and sign-in;
    - narrows its Tauri CSP to `http://127.0.0.1:3202` (and 3201 for dev).
  - `npm run start` (or a launcher script) starts the app and the scheduler together.
- **Why:** the tray is how reminders arrive.
- **Rests on:** plan, Phase 2 item 3; ADR-014.
- **Done when:**
  - a test drives the due-reminders logic with a fixed clock;
  - on the operator's PC, a reminder created through `POST /api/agent/tools/create_task` fires in the
    tray at its time.

  After A-2.

### A-4. `dev:local` for `apps/local` (code)

- **What:** `npm run dev:local` runs `apps/local` on **3200** against a throwaway database file
  under the OS temp folder.
  - The database is created fresh and seeded with made-up tasks, reminders and a token.
  - The Anthropic and Gemini keys are blanked, so there are no live AI calls.
  - It never opens `%APPDATA%\coriven\`.
  - It replaces the Supabase-based `dev:local` from #57, whose scripts move under `apps/web`'s
    reference or are deleted.
  - `.doctrine/manifest.json` `start` stays `npm run dev:local`.
- **Why:** Developer and Tester need the app running where a mistake costs nothing.
- **Rests on:** plan, Phase 2 item 4.
- **Done when:** a test shows `dev:local` refuses a database path inside `%APPDATA%\coriven\`, and
  the page on 3200 shows the seeded tasks. After A-2.

## Phase 3: memory (coarse)

### M-1. Facts, people and goals on SQLite (code)

- **What:** the tables and tools for facts, people, goals and projects, borrowed from `apps/web`'s
  memory schema and handlers and rewritten for SQLite.
- **Rests on:** plan, Phase 3. After A-2.

### M-2. The Sentinel and `tell` (code)

- **What:**
  - The Sentinel extraction, borrowed from `apps/web/src/lib/memory/sentinel.ts`, writes facts and
    entities.
  - Gemini embeddings go through the vectors module.
  - `tell` returns what was saved.
  - The Anthropic and Gemini clients read their keys from `%APPDATA%\coriven\config.json`, and are
    mocked in every test.
- **Rests on:** plan, Phase 3; decisions 003 and 006. After M-1.

### M-3. `recall_memories` and the full context summary (code)

- **What:**
  - `recall_memories` searches through the vectors module.
  - `context` adds active goals, key people and recent facts, under its size cap.
- **Rests on:** plan, Phase 3; decision 004. After M-2.

## Phase 4: the CLI and Claude Code

### L-1. `packages/cli`, the `coriven` command (code) — #53

### L-2. `coriven mcp` (code) — #54

### L-3. Claude Code setup on the operator's machine (operator)

- **What:**
  - install the CLI;
  - `coriven token set`, with the base URL set to the daily instance (`http://127.0.0.1:3202`);
  - `coriven mcp` in the user-level MCP configuration;
  - a `SessionStart` hook running `coriven context --hook`;
  - a user-level instruction line saying when to use Coriven.
- **Done when:** a new Claude Code session in any project shows the summary and lists Coriven's
  tools. After A-3.

### L-4. Split the memories (operator)

- **What:** facts about the operator's life, held in Claude Code's memory folders, are told to Coriven
  and removed there. Notes on how to work stay.
- After M-2.

### L-5. The end-to-end check (operator)

- **What:** "remind me…" said in Claude Code shows on the page with its source, fires in the tray,
  and appears in a new session's summary.

## Phase 5: running daily and the UI (coarse until the slice is used)

### B-1. The tray starts the service with Windows (code)

### B-2. Keys and settings from `%APPDATA%\coriven\config.json`, with a first-run setup (code)

### B-3. A scheduled backup, beside the per-migration one (code)

Where an off-machine copy goes waits on O-3.

### U-1. The chat, docked on the right (code)

- **What:** the in-app chat in `apps/local`, borrowed from `apps/web`'s chat engine and components.
- It has one server-persisted conversation, in a column docked on the right that never goes full width.

### U-2. The overview board as the home screen (code)

Today's tasks, reminders and goals, and pending approvals, with inline actions.

### U-3. An activity view of writes from every source (code)

### U-4. Designed empty, loading and error states (code)

### U-5. Design tokens (code)

CSS custom properties and a Tailwind theme; no raw palette values in components.

**Later, unless use shows a need:**
- a `⌘K` palette;
- a WCAG audit as its own piece of work;
- responsive breakpoints;
- tool-card deep links.

## Phase 6: retire the old app, and Tester

### R-1. Delete the hosted app (code)

- **What:** delete:
  - `apps/web`;
  - `supabase/`;
  - `vercel.json`;
  - the Supabase, Stripe and Nango dependencies;
  - the cloud-era `.env.example` entries;
  - `Docs/setup/cloud-services-setup.md`;
  - `Docs/implementation/runbooks/nango-setup.md`.

  Move whatever `apps/local` still borrows into it first.
- **Done when:** the repository holds no Supabase or Vercel code, and the checks pass. After U-1
  and M-3.

### T-1. A Doctrine Tester project (operator)

A Tester project against `npm run dev:local` (port 3200). There is no sign-in, so no saved logins.

### T-2. Tester's Sentinel step for Coriven (operator)

## The backlog

Kept from the old list and re-pointed at `apps/local`, after Phase 3:

- **BL-003, the assistant knows its own product.** A static "About Coriven" block in the chat system
  prompt. (code)
- **BL-004, times follow the configured timezone** (default `America/Chicago`). Reminders and every
  displayed time use it, and a typed "5pm" is stored as the right UTC instant. (code)
- **BL-005, general conversation without deflecting.** (code)

BL-001 (the two Sentinel modes) is dropped with `profiles`. The local app picks one mode when M-2 is
built.

## What stays live beside this file

| Path | What it is |
|---|---|
| `Docs/architecture/decisions/` | ADRs. ADR-017 is the current architecture. |
| `Docs/architecture/_main/` | Vision and architecture documents from June and July 2026. History of intent: where they disagree with ADR-017 or this file, those win. |
| `Docs/codebase/` | The map Developer made of `apps/web` (2026-12-02). Accurate for the reference app, not for `apps/local`. |
| `Docs/archive/` | Everything superseded; see its README. |
