# Conventions

> **This map describes `apps/web`, the old hosted app, now the reference only.** Coriven is being
> rebuilt local-first in `apps/local` (ADR-017, 2026-12-04); see `CLAUDE.md` and `Docs/open-work.md`.

How the code is written here, and what a new change must look like to fit in. The project's own
rules are in `CLAUDE.md` at the root; this page describes what the code does, and repeats a rule
only where it shapes the code.

## Project rules that shape the code

- **The repository is public.** Fixtures, test accounts and test data are made up and hold no
  facts about anyone's life.
- **Tests make no live AI calls.** Anthropic and Gemini clients are mocked.
- **Every table has `user_id`** referencing `auth.users.id`, with row-level security on it.
- **Migrations are fixed forward.** A new file in `supabase/migrations/`, never an edit to an
  applied one; only the operator applies them to production.
- **No `.env*` file is read or committed** except `.env.example`, the committed template.
  `apps/tray/dist/config.js` is never committed.
- **The tray is a thin shell** (ADR-003): no database client and no business logic in
  `apps/tray/`. New behaviour goes in a web API route the tray calls.
- **Work lands by pull request** from a feature branch into `development`; `main` is the
  operator's.

## TypeScript and layout

- TypeScript in strict mode everywhere. `@/*` maps to `apps/web/src/*`; shared types are imported
  from `@personal-assistant/types`.
- Files and folders are kebab-case (`chat-pane.tsx`, `context-loader.ts`); React components are
  PascalCase named exports (`export function AuthedShell`). Client components carry `'use client'`;
  Server Actions files start with `'use server'`.
- Routes follow the App Router: route groups `(app)` and `(auth)`, `route.ts` handlers exporting
  `GET`/`POST`, interactive parts of a page split into a `*-client.tsx` file beside it.
- Logic lives in `src/lib/<domain>/`; routes, actions and components stay thin and call into it.
- Database row types come from the generated `src/types/supabase.ts` (`Database`, `Json`);
  regenerate it after a migration rather than hand-writing row types.
- Code formatting follows the surrounding file: single quotes, no semicolons in most `apps/web`
  files. There is no Prettier config; ESLint (`next/core-web-vitals`, `next/typescript`) is the
  only enforced style check.

## Supabase access

Pick the client by who is acting:

| Client | From | When |
|---|---|---|
| `createAuthServerClient()` | `lib/supabase/auth-server.ts` | Pages and Server Actions acting as the signed-in user (cookies; RLS applies). |
| `createApiServerClient(request)` | `lib/supabase/api-server.ts` | API routes the tray calls (Bearer JWT or cookies; RLS applies). |
| `createServiceClient()` | `lib/supabase/server.ts` | Server-only work across users or on the user's behalf: the chat engine, tool handlers, the Sentinel, cron jobs. It bypasses RLS, so every query filters on `user_id` itself. |
| `createAuthClient()` | `lib/supabase/auth-client.ts` | Browser components. |

## Chat tools

- A tool is defined in `lib/chat/tools/registry.ts` (an Anthropic tool schema in
  `TOOL_REGISTRY`) and implemented as a handler in `handlers.ts`, mapped by name for
  `executeToolHandler`. Handlers return `{ content, is_error }` and do not throw to the engine.
- A user must have a `tool_permissions` row for the tool to be offered; `/api/chat` seeds missing
  rows enabled, and some migrations seed rows for existing users.
- Every tool call passes through the constraint gate in the engine. Consequential outbound actions
  go through `submit_for_approval` and the approval queue, not straight to a provider.
- A tool that belongs to a UI surface is listed in that surface's `tools` in
  `lib/surfaces/registry.ts`.

## Errors and logging

- **Fail open on enrichment, fail closed on authority.** Memory context, the Sentinel and
  constraint loading log and continue so chat never breaks; auth checks, cron secrets and the
  approval status transitions refuse.
- Logs are structured JSON on one line: `console.log(JSON.stringify({ event: 'cron.nightly.start', … }))`,
  with dotted or snake-case event names. Raw database errors go to the log, never into a response
  body; responses carry a generic message.
- Server Actions return `{ error?: string }` (or a data object or `{ error }`) instead of throwing
  to the client.
- Cron routes check `CRON_SECRET` with a timing-safe compare as their first step, before any
  database access.
- Status changes that can race use a conditional update on the current status
  (`.eq('status', 'pending')`).
- Content from outside (email bodies) passes through `neutralizeUntrustedOutput` before the model
  sees it; memory in the system prompt is labelled as data, not instructions.

## Tests

- Vitest, with tests in a `__tests__/` folder beside the code (`lib/memory/__tests__/sentinel.test.ts`,
  `app/api/cron/nightly/...`); a few sit beside their file (`lib/utils/timezone.test.ts`).
- `apps/web` runs in the `node` environment by default; component tests opt in with a
  `// @vitest-environment jsdom` pragma and use Testing Library with jest-dom matchers.
- Modules are mocked with `vi.mock` before importing the code under test, then typed with
  `vi.mocked`. Supabase is mocked as a chainable query builder; Anthropic, Gemini and Nango
  are always mocked.
- Route tests build a `Request` directly and call the exported handler (`GET(request)`), setting
  and clearing `process.env` values such as `CRON_SECRET` in `beforeEach`/`afterEach`.
- Tests are named for behaviour (`returns 401 when Authorization header is missing`). Many carry
  wave, story or acceptance-criterion ids from the old plans in their names and comments.
- The tray's Rust code has unit tests in `#[cfg(test)] mod tests` blocks (`poll.rs`); no command
  in the root `package.json` or the manifest runs them (`cargo test` in `apps/tray/src-tauri`
  would, [UNVERIFIED]).

## Comments

Comments explain why, and often cite the decision or plan item behind the code (`ADR-007`,
`Task 9.1.2.2.1`, `M-2`). A file changed by a later wave may carry a `FLAGGED BOUNDED EDIT` header
saying what changed and why. Old wave and task ids point into `Docs/archive/`, which is history.
