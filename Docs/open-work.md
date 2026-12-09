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
| O-1 | Delete the Supabase project | It was paused on 2026-12-04, with the Vercel project already removed and the keys rotated. A-3b works on the operator's PC (2026-12-05), so it can be deleted now. |

## Where each item stands

1. **The first slice (A-1 to A-5)**: done on 2026-12-05. See Phase 2 below.
2. **Memory (M-1 to M-3)**: filed on 2026-12-05 as #80 to #83.
3. **The Claude Code setup (L-3 to L-5)**: the operator's. L-3 can start now; the memory split (L-4)
   waits for M-2b.
4. **Running daily and the UI (B-1 to B-3, U-1 to U-5, BL-003 and BL-005)**: filed on 2026-12-05 as
   #84 to #93.
5. **Retiring the old app (R-1) and Tester (T-1, T-2)** last.

Each issue names the one it depends on, so Developer takes them in order. The order also keeps
issues that change the same files (`src/server/tools/index.ts`, `package.json`, the nav, the home
page) from running side by side. Migration numbers are reserved: `0002` is M-1's, `0003` is U-1a's.

Issues leave `Docs/` out of their file scope; this file is updated outside them, as they merge.

## Phase 2: the first slice, "remind me" end to end

Goal: "remind me Friday at 3pm to water the plants", said through the CLI or Claude Code, creates a
task and its reminder in `apps/local`, shows on a page with its source, and fires in the tray. A
locked constraint blocks it. The data is one file outside the repository, and a backup of it
restores.

**Done on 2026-12-05.** On the operator's PC:
- a reminder made through `create_task` with a local time was stored in UTC, and fired in the tray
  at that local time; so did one made with `coriven remind --at`;
- better-sqlite3 loaded under `next start` and under `next dev --turbopack` (`dev:local`);
- the token saved in the tray once PR #78 worked around keyring 4.1.3, which never sets its default
  store;
- a live `db.backup()` of `coriven.db` passed `integrity_check`, and every table's row count
  matched the original.

A backup is taken only before a migration until B-3 adds a scheduled one.

## Phase 3: memory

### M-1. Memory tables, and the goal, project, entity and user-context tools (code) — #80

- **What:** migration `0002_memory.sql` (entities, memories, life areas, goals, projects, user
  context; `tasks` gains `goal_id` and `project_id`), and the tools that write records directly.
- **Rests on:** plan, Phase 3; decision 003. Depends on nothing open.

### M-2a. Async tool handlers, the `config.json` reader, the AI clients (code) — #81

- **What:** handlers may return a Promise; `src/server/config.ts` reads the keys (environment
  variables win); `src/server/ai.ts` builds the Anthropic and Gemini clients.
- **Rests on:** decision 006. After M-1.

### M-2b. The Sentinel, embeddings, `save_memory` and `tell` (code) — #82

- **What:** Gemini embeddings through the vectors module, the writer (add, supersede, tombstone), the
  Sentinel, `save_memory`, and a `tell` that returns what was saved.
- **The Sentinel's mode** (BL-001 was dropped so this picks one): `tell` awaits it; the chat runs it
  after its reply without waiting.
- **Rests on:** decisions 003 and 006. After M-2a.

### M-3. `recall_memories` and the full context summary (code) — #83

- **What:** `recall_memories` through the vectors module; the context summary gains active goals, key
  people and recent facts, under its size cap.
- **Rests on:** decision 004. After M-2b.

## Phase 4: the CLI and Claude Code

### L-3. Claude Code setup on the operator's machine (operator)

- **What:**
  - install the CLI;
  - `coriven token set`, with the base URL set to the daily instance (`http://127.0.0.1:3202`);
  - `coriven mcp` in the user-level MCP configuration;
  - a `SessionStart` hook running `coriven context --hook`;
  - a user-level instruction line saying when to use Coriven.
- **Done when:** a new Claude Code session in any project shows the summary and lists Coriven's
  tools. After A-3b.

### L-4. Split the memories (operator)

- **What:** facts about the operator's life, held in Claude Code's memory folders, are told to Coriven
  and removed there. Notes on how to work stay.
- After M-2.

### L-5. The end-to-end check (operator)

- **What:** "remind me…" said in Claude Code shows on the page with its source, fires in the tray,
  and appears in a new session's summary.

## Phase 5: running daily and the UI

### U-5. Design tokens (code) — #84

- **What:** Tailwind v4 and role-named CSS properties with light and dark modes, and a test that
  fails on a raw colour or a palette utility. It comes first so no screen ships raw colours.
- The values are placeholders until a design system is authored for Coriven; the role names stay.
- After M-2a (both change `package.json`).

### U-4. Designed empty, loading and error states (code) — #85

- **What:** shared `EmptyState`, `LoadingState` and `ErrorState`, the route `loading`, `error` and
  `not-found` pages, and jsdom component tests. After U-5.

### U-1a. The chat engine and its stored conversation (code) — #86

- **What:** migration `0003_chat.sql` (one conversation; tool results are stored), the engine
  (streaming, tools through `runTool` with source `chat`, at most 10 turns, the Sentinel after the
  reply), and `POST`/`GET /api/chat`.
- **Who may call `/api/chat`:** a token, or the page itself, recognised by an `Origin` header that is
  present and is the service's own. The middleware's guards are unchanged.
- After M-3.

### U-1b. The shell, and the chat docked on the right (code) — #87

- **What:** the header and nav, the page in the main column, and the chat in a fixed column on the
  right that never goes full width (a drawer on narrow screens). After U-1a and U-4.

### U-2. The overview board as the home page (code) — #88

- **What:** Today, Coming up and Goals, with "done" and "snooze" in place through server actions that
  call `runTool` with source `web`.
- Pending approvals are left out: `apps/local` has no approval flow until email and calendar come.
- After U-1b and M-1.

### U-3. The activity page (code) — #89

- **What:** `/activity` lists `audit_log`, newest first, filtered by source. After U-2.

### B-2. The AI keys from a Settings page, with a first-run notice (code) — #90

- **What:** `config.ts` gains an atomic `setKeys` that keeps the CLI's keys; `/settings` shows only a
  key's last four characters. After U-3.

### B-3. The worker and a daily local backup (code) — #91

- **What:** `npm run worker -w apps/local`, a single-instance process beside the service. Its first
  job is a daily `db.backup()`, keeping the 14 newest daily backups and never deleting a migration
  backup.
- Backups stay on this PC, in `%APPDATA%\coriven\backups\` (operator, 2026-12-05). No copy leaves the
  machine; that is reopened only if the operator asks for an off-machine copy.
- After M-1.

### B-1. The tray starts the service and the worker (code) — #92

- **What:** at start, if `/api/health` doesn't answer, the tray starts `npm run start` and
  `npm run worker` from `service.repo_dir` in `config.json`, inside a Job Object so nothing outlives
  it. With the tray's "Start with Windows" toggle on, the whole app starts at login.
- The operator adds `service.repo_dir` to `config.json` once (an operator step, like L-3).
- After B-3.

**Later, unless use shows a need:**
- a `⌘K` palette;
- a WCAG audit as its own piece of work;
- tool-card deep links.

## Phase 6: retire the old app, and Tester

### R-1. Delete the hosted app (code, but not a Developer issue)

- **What:** delete:
  - `apps/web`;
  - `supabase/`;
  - `vercel.json`;
  - the Supabase, Stripe and Nango dependencies;
  - the cloud-era `.env.example` entries;
  - `Docs/setup/cloud-services-setup.md`;
  - `Docs/implementation/runbooks/nango-setup.md`.

  Move whatever `apps/local` still borrows into it first.
- **Done when:** the repository holds no Supabase or Vercel code, and the checks pass. After U-1b
  and M-3.
- **Why not an issue:** it touches hundreds of files (Developer's limit is 20), removes most of the
  tests (Developer holds a PR that does), and deletes `supabase/migrations/**`, which is frozen. It is
  done as a pull request with the operator, not through Developer.

### T-1. A Doctrine Tester project (operator)

A Tester project against `npm run dev:local` (port 3200). There is no sign-in, so no saved logins.

### T-2. Tester's Sentinel step for Coriven (operator)

## The backlog

- **BL-003, the assistant knows its own product**, and **BL-005, general conversation without
  deflecting**: filed together as #93, since both change the chat's system prompt. After U-1a.
- **BL-004, times follow the configured timezone:** closed as covered. Since A-5, every time shown
  or returned is in the PC's zone, which is the operator's, and a time typed with no offset is read
  as local.

BL-001 (the two Sentinel modes) is dropped with `profiles`; M-2b picks one mode.

## What stays live beside this file

| Path | What it is |
|---|---|
| `Docs/architecture/decisions/` | ADRs. ADR-017 is the current architecture. |
| `Docs/architecture/_main/` | Vision and architecture documents from June and July 2026. History of intent: where they disagree with ADR-017 or this file, those win. |
| `Docs/codebase/` | The map Developer made of `apps/web` (2026-12-02). Accurate for the reference app, not for `apps/local`. |
| `Docs/archive/` | Everything superseded; see its README. |
