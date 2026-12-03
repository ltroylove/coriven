# Overview

Coriven is an AI personal assistant: tasks, reminders, goals and projects, a persistent memory of
the user, and a daily briefing, driven by Anthropic Claude with tool use. The user talks to it in
a chat pane; Claude calls tools that read and write the user's records. A desktop tray app polls
the web app's API and raises native notifications for due reminders, briefings, pending approvals
and detected patterns.

The repository is an npm workspaces monorepo (`apps/*`, `packages/*`).

## Parts

| Part | Where | What it is |
|---|---|---|
| Web app | `apps/web/` | Next.js 15 App Router app: UI pages, Server Actions, REST API routes, the chat engine, the memory "Sentinel", scheduled jobs called by Vercel Cron. Deployed to Vercel. |
| Tray | `apps/tray/` | Tauri v2 app (Rust plus a small plain-JS webview). A thin shell: signs in with Supabase, keeps the refresh token in the OS secure store, polls the web app's API with a Bearer token, fires notifications. No business logic and no database access. |
| Shared types | `packages/types/` | TypeScript types shared by the web app (`@personal-assistant/types`). Source-only, no build step. |
| Database | `supabase/` | Supabase config for the local stack and SQL-first migrations: Postgres with row-level security, Auth, pgvector. |
| Git hook | `.githooks/` | A `pre-push` hook that refuses pushes to `main`. |

## Languages, frameworks and services

- TypeScript (strict), React 19, Next.js 15, Tailwind CSS 4, Vitest 4 with Testing Library.
- Rust (Tauri v2, tokio) for the tray, with plain JavaScript in its webview.
- SQL migrations for Supabase Postgres 17.
- **Supabase**: Postgres, Auth (cookie sessions in the browser, Bearer JWTs from the tray), pgvector.
- **Anthropic** (`@anthropic-ai/sdk`): `claude-sonnet-4-6` for chat, `claude-haiku-4-5-20251001`
  for memory extraction and other cheap calls (`apps/web/src/lib/anthropic.ts`).
- **Gemini** (`@google/genai`): `gemini-embedding-2` embeddings for memory search
  (`apps/web/src/lib/memory/embedding.ts`), decision 006.
- **Upstash Redis**: optional cache for the memory context package; skipped when its variables are
  unset. `Docs/open-work.md` (S-8, decision 005) plans to remove it.
- **Nango**: OAuth connections for email and calendar providers (`apps/web/src/lib/integrations/nango.ts`).
  Out of scope for current work, but the code is live.
- **Vercel**: hosting and the crons in `vercel.json`.

## How the parts fit

```
Browser ──cookie session──▶ apps/web (pages, Server Actions, /api/chat SSE)
                               │  chat engine ─▶ Anthropic (tool use loop)
                               │       └─▶ tool handlers ─▶ Supabase (RLS tables)
                               │  Sentinel (after each message) ─▶ Haiku + Gemini ─▶ memory tables
                               │                                  └─▶ sentinel_context (+ Upstash)
Vercel Cron ──CRON_SECRET──▶ /api/cron/* ─▶ lib/jobs, lib/email, lib/calendar ─▶ Supabase, Nango
Tray ──Bearer JWT──▶ /api/tasks/due, /api/briefing/*, /api/approvals/pending, /api/patterns/*
```

Three design pieces carry most of the weight, and each has a home in the code:

- **Memory**: `apps/web/src/lib/memory/`. Extraction runs after a message is saved; it writes
  entities and facts, then assembles a bounded context package that the next turn reads.
- **Pre-action constraint gate** (ADR-007): `apps/web/src/lib/chat/constraints/`, called by the
  chat engine before every tool handler runs, and again by the approval executor.
- **Approval queue with an append-only audit log** (ADR-009): `apps/web/src/lib/approvals/` and
  `apps/web/src/app/actions/approvals.ts`. Outbound email and calendar writes go through it.

## Where the code differs from the architecture document

`Docs/architecture/_main/04-Architecture.md` is the intent from mid-2026; `Docs/open-work.md` is
the current plan and wins where they disagree. Against the code:

- The architecture names an **n8n worker**, **Stripe**, and `DATA_ENCRYPTION_KEY`,
  `N8N_WEBHOOK_*` and `STRIPE_*` variables. None of them appears in `apps/` or `packages/`.
  Approved actions call providers directly through Nango tokens (`lib/approvals/executors/`).
- The architecture treats **Upstash** as the primary context read; the code treats it as optional
  and falls back to the `sentinel_context` table, then to inline assembly.
- The tray's `README.md` says **Open App** defaults to `http://localhost:3000`; `lib.rs` defaults to
  `https://coriven.app` unless `CORIVEN_WEB_URL` is set.
