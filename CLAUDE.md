# Coriven

An AI personal assistant (product name: **Coriven**): tasks, reminders, goals and a persistent
memory, driven by Claude with tool use. A Next.js web app, a Supabase database, and a Tauri tray
app that delivers reminders on the desktop.

## Open work

**`Docs/open-work.md` is the only list of open work.** Read it before planning anything. Work is
tracked as GitHub issues; an item becomes an issue when it is picked up. Everything under
`Docs/archive/` is history and is not used to decide what to build.

## Git workflow

Feature → `development` → `main`.

- **Every change lands through a pull request.** A branch is cut from `development` and its pull
  request targets `development`.
- **A pull request into `development` merges after review**, once its review comments are
  addressed.
- **`main` is the operator's.** Only the operator merges `development` into `main`.
- Never push to `main` or `development` directly, and never force-push either.

## Paths that need the operator

- `supabase/migrations/**`: a migration may be written and proved on the local stack, but only the
  operator applies it to production. Never edit a migration that has been applied; fix forward in
  a new file. Only the operator runs `npx supabase db push`: it pushes to the linked production
  project.
- `.env`, `.env.local` and every other `.env*` file except `.env.example`: never read, written or
  committed. `.env.example` is the committed template and lists every variable.
- `apps/tray/dist/config.js`: the tray's local configuration. Never committed.
- Production Supabase, Vercel settings and deployments are the operator's.

## Rules for every change

- **The repository is public.** Issues, pull requests, commit messages, fixtures, test accounts and
  documents hold no facts about anyone's life. Test data is made up.
- **Tests make no live AI calls.** Anthropic and OpenAI clients are mocked.
- The checks for a change are `npm run typecheck`, `npm run lint` and `npm test`. `npm run build`
  (`next build`) needs live environment variables and is not one of them.
- A single test file runs from the root by its path: `npx vitest run <path>`.

## The local database

The local stack is Supabase project `coriven` on ports 54420–54429 (`supabase/config.toml`), so it
can run beside another project's stack on the default ports. `npx supabase start` builds it from
empty and applies all 30 migrations; `npx supabase stop` stops it. `npm run db:local:users` seeds
its made-up test account, and `npm run dev:local` runs the app against it with every live AI,
Nango and payment key blanked (`Docs/codebase/running.md`).

**Ports.** Coriven's local ports are 3200–3209 for the app and 54420–54429 for Supabase; port 3000
is no app's. The slots: 3200 is `npm run dev:local` (the test slot, where Doctrine Tester points),
3201 is `npm run dev`, 3202 a local production build (`npm start` in `apps/web`), 3203 a
Playwright `webServer`. The auth `site_url` and redirect URL in `supabase/config.toml` name 3200.

## Project structure

```
apps/
  web/    Next.js 15 app (UI and API routes), deployed to Vercel
  tray/   Tauri desktop tray (Windows-first, ADR-014); dist/ is tracked, dist/config.js is not
packages/
  types/  shared TypeScript types
supabase/
  migrations/  SQL-first migrations
Docs/
  open-work.md   the only list of open work
  architecture/  product and architecture documents, and ADRs (decisions/)
  implementation/runbooks/, setup/   setting up external services
  archive/       everything superseded; see its README
```

## Stack

- Next.js 15 (App Router), React 19, TypeScript in strict mode, Tailwind CSS 4
- Supabase: Postgres, Auth, pgvector; row-level security on every table
- Anthropic Claude with tool use; OpenAI for embeddings (ADR-006, in `04-Architecture.md`)
- Vercel for hosting and crons (`vercel.json`)

## Conventions

- `@/*` maps to `apps/web/src/*`.
- Supabase clients live in `apps/web/src/lib/supabase/`.
- Server Actions live in `apps/web/src/app/actions/`.
- Shared types are imported from `@personal-assistant/types`.
- Every table has `user_id` referencing `auth.users.id`, with row-level security on it.
- The chat's tools are defined in `apps/web/src/lib/chat/tools/registry.ts` and run through
  `executeToolHandler` in `handlers.ts`.

## Supabase commands

```bash
npx supabase start                                  # local stack, all migrations applied
npx supabase migration new <description>            # scaffold a migration
npx supabase db reset                               # rebuild the local database from the migrations
npx supabase gen types typescript --local > apps/web/src/types/supabase.ts
```
