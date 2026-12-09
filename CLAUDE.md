# Coriven

A personal assistant (product name: **Coriven**): tasks, reminders, goals and a persistent memory,
driven by Claude with tool use.

**It is being rebuilt as a local-first, single-user app** (ADR-017, 2026-12-04):
- one service on the owner's PC, reachable only from `127.0.0.1`;
- data in a SQLite file outside the repository;
- a browser UI;
- a Tauri tray that delivers reminders;
- Claude Code as the main client, through the `coriven` CLI and MCP server.

Nothing is hosted. The old hosted app was taken down on 2026-12-04.

## Open work

**`Docs/open-work.md` is the only list of open work.** Read it before planning anything. Work is
tracked as GitHub issues; an item becomes an issue when it is picked up. Everything under
`Docs/archive/` is history and is not used to decide what to build.

## Which app is live

- **`apps/local`** is the app being built (ADR-017). New work goes here.
- **`apps/web`** is the old hosted app (Next.js on Supabase). It is the **reference**: read it and borrow
  from it, but don't add features to it or fix it.
  - Each part is rewritten for SQLite as it moves to `apps/local`.
  - `apps/web` and `supabase/` are deleted when `apps/local` replaces them (open-work R-1).
- **`packages/types`** holds the shared tool registry (`tool-definitions.ts`), which both apps and
  `packages/cli` import.
- **`packages/cli`** is the `coriven` CLI and MCP server.

## Git workflow

Feature → `development` → `main`.

- **Every change lands through a pull request.** A branch is cut from `development` and its pull
  request targets `development`.
- **A pull request into `development` merges after review**, once its review comments are
  addressed.
- **`main` is the operator's.** Only the operator merges `development` into `main`.
- Never push to `main` or `development` directly, and never force-push either.

## Paths that need the operator

- **`%APPDATA%\coriven\`** holds the owner's real data: `coriven.db`, `backups\` and `config.json`
  with the AI keys. No test, script or run reads or writes it. Tests use in-memory databases, or
  files under the OS temp folder.
- **`.env`, `.env.local` and every other `.env*` file** except `.env.example`: never read, written or
  committed.
- **`apps/tray/dist/config.js`**: the tray's local configuration. Never committed.
- **`supabase/migrations/**`**: frozen. The hosted database is gone, so nothing new is written here.
  `apps/local`'s migrations live in `apps/local` and run at startup.

## Rules for every change

- **The repository is public.** Issues, pull requests, commit messages, fixtures, test accounts and
  documents hold no facts about anyone's life. Test data is made up.
- **Tests make no live AI calls.** The Anthropic and Gemini clients are mocked.
- **The checks for a change** are `npm run typecheck`, `npm run lint` and `npm test`.
- **A single test file** runs from the root by its path: `npx vitest run <path>`.
- **`apps/local` listens on `127.0.0.1` only**, and keeps its guards (ADR-017):
  - a `Host` check;
  - a same-`Origin` check, with no CORS;
  - a token on every request that isn't from the browser page.

  A change that loosens any of them needs the operator.
- **Times are stored in UTC; every time shown to a person or returned to Claude is local, with its
  offset** (`apps/local/src/server/time.ts`).
- **Vectors go through the one vectors module** (ADR-017). Nothing else calls sqlite-vec.
- **Single-user:** `apps/local` has no `user_id`, no row-level security and no sign-in. Don't port them
  from `apps/web`.

## Ports

Coriven's local ports are 3200–3209, from the owner's ports schedule. Port 3000 is no app's.

| Port | Use |
|---|---|
| 3200 | `npm run dev:local`, against a throwaway database (the test slot, where Doctrine Tester points) |
| 3201 | `npm run dev` |
| 3202 | the daily instance: a production build, `next start` |
| 3203 | a Playwright `webServer` |

`apps/web`'s Supabase stack used 54420–54429 (`supabase/config.toml`). It is only needed to run the
reference app.

## Project structure

```
apps/
  local/  the local-first app: Next.js on 127.0.0.1, SQLite, a scheduler process (ADR-017)
  web/    the old hosted app on Supabase: reference only, deleted later
  tray/   Tauri desktop tray (Windows-first, ADR-014); dist/ is tracked, dist/config.js is not
packages/
  types/  shared TypeScript types and the tool registry
  cli/    the coriven CLI and MCP server
supabase/ the old app's config and migrations, frozen
Docs/
  open-work.md   the only list of open work
  architecture/  product and architecture documents, and ADRs (decisions/)
  archive/       everything superseded; see its README
```

`apps/local` and `packages/cli` appear as their first issues land.

## Stack

- Next.js 15 (App Router), React 19, TypeScript in strict mode, Tailwind CSS 4
- SQLite through `better-sqlite3`, and `sqlite-vec` 0.1.9 for vector distance (ADR-017)
- Anthropic Claude with tool use, and Gemini `gemini-embedding-2` for embeddings
- Tauri v2 for the tray

## Conventions

- Shared types and the tool registry are imported from `@personal-assistant/types`.
- In `apps/web`, `@/*` maps to `apps/web/src/*`, and tools run through `runTool` and
  `executeToolHandler`. `apps/local` keeps the same `runTool` shape: the constraint gate (ADR-007) and
  the audit, with its `source`.
