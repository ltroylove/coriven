# Flows

> **This map describes `apps/web`, the old hosted app, now the reference only.** Coriven is being
> rebuilt local-first in `apps/local` (ADR-017, 2026-12-04); see `CLAUDE.md` and `Docs/open-work.md`.

The entry points, and how a request, a command or an event moves through the code from each.

## Entry points

| Entry point | Where | Triggered by |
|---|---|---|
| Middleware | `apps/web/src/middleware.ts` | Every web request except static assets |
| Pages and Server Actions | `apps/web/src/app/(app)/`, `(auth)/`, `app/actions/` | The browser |
| Chat | `POST /api/chat` (`apps/web/src/app/api/chat/route.ts`) | `ChatPane` (`components/chat/chat-pane.tsx`) |
| Cron routes | `GET /api/cron/*` | Vercel Cron, on the schedules in `vercel.json` |
| Tray API routes | `/api/tasks/due`, `/api/tasks/[id]/snooze`, `/api/briefing/today`, `/api/briefing/[id]/deliver`, `/api/approvals/pending`, `/api/patterns/new`, `/api/patterns/[id]/acknowledge` | The tray's poll loop |
| Tray process | `apps/tray/src-tauri/src/main.rs` → `lib.rs` `run()` | The user starting the tray, or autostart at login |

## Authentication on the way in

1. `middleware.ts` builds a cookie-backed Supabase client and calls `auth.getUser()` on every
   request, refreshing the session cookie.
2. With no user, it redirects to `/signin?next=<path>`, except for `/`, `/signin*`, `/api/auth*`,
   and Bearer requests whose path is in `TRAY_API_ROUTES` (`/api/tasks/due`,
   `/api/briefing/today`, `/api/approvals/pending`, and paths beneath them).
3. Route handlers then authenticate again: pages and actions with `createAuthServerClient()`
   (cookies, RLS applies), tray routes with `createApiServerClient(request)` (Bearer JWT if present,
   else cookies; RLS applies either way), cron routes by comparing the Bearer token with
   `CRON_SECRET`.

Observed gap: the tray also calls `/api/tasks/{id}/snooze`, `/api/briefing/{id}/deliver`,
`/api/patterns/new` and `/api/patterns/{id}/acknowledge` with a Bearer token, and those routes are
built for it, but `TRAY_API_ROUTES` does not list them. By the middleware's code, such a call with
no cookie session is redirected to `/signin` rather than reaching the route. Whether this breaks
the tray in practice is [UNVERIFIED]; a request to one of those paths with only a Bearer header
against a running app would settle it. The `/api/cron/*` routes are not listed either; Vercel Cron
calls them with `Authorization: Bearer $CRON_SECRET` and no session, so the same question applies
to them [UNVERIFIED].

## A chat turn

1. `ChatPane` posts `{ messages, conversationId }` to `/api/chat`. The conversation id comes from
   `ConversationProvider` (`components/providers/conversation-provider.tsx`).
2. The route checks the user, seeds a `tool_permissions` row for every tool in `ALL_TOOL_NAMES`
   (insert-if-missing), and opens an SSE stream around `runChatEngine`
   (`lib/chat/engine.ts`).
3. `runChatEngine`:
   - reads the user's `tool_permissions` and `profiles.sentinel_mode`, and loads
     `behavioral_constraints` (a load failure is logged and the turn continues without them);
   - in `sync` mode, saves the user message and waits for `runSentinel` up to
     `SENTINEL_SYNC_TIMEOUT_MS` (default 8000), sending a `context_building` event;
   - loads memory context with `loadMemoryContext`: the `sentinel_context` row (5 s timeout,
     rejected when older than 24 hours), then inline `assembleContext`;
   - builds the system prompt: task rules, memory sections marked as data not instructions, the
     constraint notice, a cross-context section when two or more read stores are enabled, and the
     list of disabled tools;
   - in `async` mode, saves the user message and fires `runSentinel` without awaiting it.
4. The tool-use loop, up to 10 turns: stream a Claude message (`claude-sonnet-4-6`), forwarding
   `text_delta` events. For each `tool_use` block:
   - `evaluateConstraint` checks it. A **locked** match returns an error `tool_result` and the
     handler never runs. An **unlocked** match runs the handler and prefixes a warning to its
     result.
   - `executeToolHandler(name, input, userId)` runs the handler from `handlers.ts`, which reads or
     writes Supabase with the service-role client filtered on `user_id`.
   - `tool_use` and `tool_result` events go to the client.
5. When Claude stops asking for tools, the assistant text and tool calls are saved to
   `conversation_messages` (the `conversations` row is upserted, and titled from the first user
   message), `runSentinel` fires on the assistant text, and a `done` event closes the stream.

## Memory extraction (the Sentinel)

`runSentinel(userId, text, role)` in `lib/memory/sentinel.ts` never throws:

1. Haiku extracts entities and facts from the message (nothing is extracted from a message under 10 characters, `MIN_MESSAGE_LENGTH`).
2. Entities are upserted into `entity_profiles` on `(user_id, name)`.
3. Each fact goes through `classifyAndWriteMemory` (`writer.ts`), which embeds it once with Gemini
   (`embedMemory`), uses that vector both to find similar memories and as the new row's
   `embedding`, and writes `memories`, superseding rather than overwriting. If embedding fails,
   the row is still written, with a `null` embedding. A write the database refuses makes it
   throw, so the fact lands in `failed`, not `facts`.
4. `assembleContext` builds the package (entity profiles, relevant memories via the
   `match_memories` RPC, recent summaries, user context).
5. The package is written to `sentinel_context`, its only store, with one upsert on `user_id`.

## Actions that need approval

1. Claude calls `submit_for_approval`. The handler validates the payload
   (`payload-validator.ts`), inserts a `pending` row in `approval_queue`, and writes an audit entry.
2. The chat shows an inline approval card (`components/approvals/inline-approval-card.tsx`); the
   `/activity` page lists history.
3. The user approves, edits and approves, cancels, or retries a failure through the Server Actions
   in `app/actions/approvals.ts`. Each checks ownership, moves the status with a conditional update
   guarded on the current status, and writes `audit_log`.
4. `executeApprovedAction` (`lib/approvals/executors/router.ts`) atomically claims the row
   (`approved` or `failed` → `executing`), re-reads it, re-checks constraints, calls the email or
   calendar executor with a Nango provider token, then writes `executed` or `failed` and an audit
   entry. This is where data leaves the system to the user's mail and calendar providers.

## Scheduled jobs

Each cron route checks `CRON_SECRET` first, then calls into `lib/`, logging structured JSON events.

| Route | Schedule (`vercel.json`, UTC) | Calls |
|---|---|---|
| `/api/cron/nightly` | daily 12:00 | `recomputeMomentum`, `detectAndNudgeStaleGoals` (`lib/jobs/momentum.ts`) |
| `/api/cron/daily-briefing` | every 30 min | `assembleBriefing` for users inside their briefing window (`lib/jobs/briefing.ts`, `lib/utils/timezone.ts`) → `daily_briefings` |
| `/api/cron/email-poll` | every 15 min | `fetchNewMessageHeaders`, `triageBatch` (`lib/email/`) → `email_metadata` |
| `/api/cron/calendar-sync` | hourly | `syncCalendars` (`lib/calendar/sync.ts`) → `calendar_events` |
| `/api/cron/meeting-prep` | every 5 min | `generateDueBriefs` (`lib/jobs/meeting-prep.ts`) → `meeting_briefs` |
| `/api/cron/followup-detection` | daily 13:00 | `detectFollowUps` (`lib/email/followup.ts`) → `followup_candidates` |
| `/api/cron/detect-patterns` | daily 03:00 | `runPatternDetection` (`lib/jobs/detect-patterns.ts`) → `detected_patterns` |
| `/api/cron/weekly-review` | Fridays 17:00 | `assembleWeeklyReview`, `storeWeeklyReview` (`lib/jobs/weekly-review.ts`) |

The email and calendar jobs need a Nango connection per user; with email and calendar out of
scope (`Docs/open-work.md`), they find no connections [UNVERIFIED: depends on production data].

## The tray

1. `run()` registers plugins and commands, builds the tray menu, and starts `start_poll_loop`.
2. The webview (`dist/app.js`) signs in with Supabase email and password, stores the refresh token
   through the `secure_store` command, and tells Rust the access token (`notify_signed_in`). On
   start it restores the session from the stored refresh token.
3. Every 5 minutes `run_poll_cycle` fetches `GET /api/tasks/due` with `Authorization: Bearer
   <access token>`, notifies for reminders not yet in its de-duplication cache, then polls the
   briefing, approvals and patterns routes, and flushes snoozes queued while offline.
4. Reminder actions in the picker window go back to Rust (`reminder_action`) and out as
   `POST /api/tasks/{id}/snooze`.

## Browser pages and Server Actions

Pages under `(app)/` are server components that read through `createAuthServerClient()`. Edits go
through Server Actions in `app/actions/` (tasks, goals, constraints, memory, profile, email,
integrations), which call `revalidatePath` when they change data. Settings' tool toggles call
`/api/tools/[toolName]`.
