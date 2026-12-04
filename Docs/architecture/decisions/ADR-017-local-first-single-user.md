---
datecreated: "2026-12-04"
lastupdated: "2026-12-04T00:00:00"
version: "1.0"
type: adr
status: Accepted
domain: architecture
adrid: "ADR-017"
deciders: "Roy Love"
product:
  - "coriven"
tags: [architecture, local-first, sqlite, single-user, security, hosting]
relateddocuments:
  - "Docs/open-work.md"
  - "Docs/architecture/decisions/ADR-015-api-bearer-auth-for-desktop-tray.md"
  - "Docs/architecture/decisions/ADR-016-agent-personal-access-tokens.md"
---

# ADR-017: Coriven Is a Local-First, Single-User App on SQLite

**Status**: Accepted **Date**: 2026-12-04 **Deciders**: Roy Love

**Supersedes:**
- ADR-001 (Supabase and pgvector) and ADR-011 (the entity-cap paywall).
- The hosting parts of ADR-010 (Vercel Cron) and ADR-015 (Supabase JWTs for the tray).
- ADR-016 is kept in substance: personal access tokens remain the credential for every client other
  than the browser page. They are now stored in SQLite, with no `user_id`.

## Context

Coriven was built as a hosted, multi-user product:
- Next.js on Vercel;
- Supabase Auth, row-level security and `user_id` on every row;
- Stripe and an entity cap.

In December 2026 its owner decided three things:
- **It is a personal tool, not a product**, and will not be one any time soon.
- **The hosted shape is a security exposure.** The app ran on the open internet. The host held the
  Supabase service-role key, which bypasses every row-level policy. The personal data sat in a database
  whose API is public by design.
- **Its shape will keep changing as it is used.** The architecture should make change cheap, more than
  it should minimise the work left on the old plan.

The hosted deployment was removed on 2026-12-04. The Supabase project is paused, and is deleted once the
local app works.

## Decision

**One local service, single-user, reachable only from the machine it runs on.**

- **A new workspace, `apps/local`.**
  - It holds a Next.js app bound to `127.0.0.1`, and a small scheduler process beside it.
  - `apps/web` stays unchanged as the reference parts are borrowed from, and is deleted once `apps/local`
    replaces it.
- **The database is SQLite through `better-sqlite3`**, in WAL mode, so the app and the scheduler share
  one file.
  - The file lives at `%APPDATA%\coriven\coriven.db`, outside every repository.
  - Numbered `.sql` migrations run at startup. Before each one, the file is copied with SQLite's online
    backup to `%APPDATA%\coriven\backups\`.
- **Embeddings** (Gemini, 1536 dimensions) are float32 BLOBs, searched by brute-force cosine distance with
  `sqlite-vec` 0.1.9, pinned to that exact version.
  - One module writes and reads vectors. It normalises them to unit length, and rejects any non-finite
    value or wrong length. This guards sqlite-vec issues #324 and #325.
  - It is the only code that calls sqlite-vec.
  - It has a JavaScript dot-product fallback, tested to rank the same.
- **Data access is plain `better-sqlite3`** behind one typed module per group of tables. There is no
  ORM and no query builder.
- **Guarding localhost:**
  - Every request's `Host` must be `127.0.0.1:<port>` or `localhost:<port>`, against DNS rebinding.
  - A browser request whose `Origin` is not the service's own is refused, and there is no CORS.
  - The CLI, the MCP server and the tray send `Authorization: Bearer cvn_…` (ADR-016's tokens).
  - The browser page has no sign-in. A process that could get past the `Origin` check already runs on
    the machine and could read the database file directly.
- **The tray** stops using Supabase. It polls the local service with a token, and its CSP allows only the
  local service.
- **AI keys** (Anthropic, Gemini) are read from `%APPDATA%\coriven\config.json`, never from the
  repository.
- **Ports** follow the owner's ports schedule (Coriven is index 2):
  - 3202 is the daily instance (`next build`, then `next start`);
  - 3201 is `next dev`;
  - 3200 is `dev:local` against a throwaway database;
  - 3203 is reserved for a Playwright `webServer`.
- **The agent API contract is unchanged.** `POST /api/agent/tools/:name`, `POST /api/agent/tell` and
  `GET /api/agent/context` keep their request and response shapes, so the CLI and the MCP server work
  against either app.

## Options considered

1. **Keep the hosted app and harden it** (locked sign-ups, MFA, IP limits). It keeps the public server,
   the service-role key on the host, and the multi-user overhead on every change.
2. **A desktop shell, still on hosted Supabase.** It removes the public server. It keeps a hosted copy of
   the data, and Supabase Auth, row-level security and `user_id` on every change.
3. **Local-first and single-user. Chosen.** No hosted component except the AI calls, and the cheapest to
   change.

On the database:
- **PGlite** with pgvector would keep more of the Postgres SQL. It was rejected for open reports of no
  data-directory lock and no fsync on Node, a data directory of about a thousand files, and Postgres
  major-version jumps inside 0.x releases.
- **`node:sqlite`** is not used while the machine runs Node 22.15.1. There it is still under active
  development and has no `backup()`.

## Consequences

- No access from a phone or another computer. Scheduled jobs run only while the PC is on.
- Backups are the owner's. Whether a copy leaves the machine is the owner's call. An off-machine copy is
  a hosted copy.
- `supabase/`, the Supabase dependencies, Stripe and Nango are deleted with `apps/web`.
- Every Supabase query in `apps/web` is rewritten, not ported, as each part moves to `apps/local`.

## What would reopen it

- Coriven is to serve anyone else, or needs to be reached from another device.
- Jobs that must run while the PC is off become important.
- Recall needs an ANN index (more than about 100,000 vectors, or search slower than about 200 ms).
- `node:sqlite` becomes stable, with backup and extension loading, on the machine's Node line.
