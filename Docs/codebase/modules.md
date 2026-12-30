# Modules

> **This map describes `apps/web`, the old hosted app, now the reference only.** Coriven is being
> rebuilt local-first in `apps/local` (ADR-017, 2026-12-04); see `CLAUDE.md` and `Docs/open-work.md`.

Where things live, one section per source folder. Deeper folders are described inside their
parent's section.

## `.githooks/`

Local git hooks, versioned so every clone can use them.

- `pre-push`: refuses any push whose remote ref is `refs/heads/main`, telling the user to open a
  pull request from `development` instead.
- Enabled per clone with `git config core.hooksPath .githooks`. Nothing in the repository sets this
  automatically; whether a given clone has it on is [UNVERIFIED] (check `git config core.hooksPath`).
- The server-side counterpart is `.github/workflows/pr-branch-check.yml`, which fails a pull
  request into `main` whose source branch is not `development`.
- Depends on nothing; used by nothing else in the code.

## `apps/`

The applications, each an npm workspace:

- `apps/local/`: the local-first app being built (ADR-017). Today it holds the store, the worker
  (a daily local backup) and the service shell: the guards, the tokens, `runTool` with the constraint gate and the audit, the
  task, reminder and constraint tools, the agent routes, a health route and a page at `/`.
- `apps/web/`: the old hosted web app, now the reference only.
- `apps/tray/`: the desktop tray.

They share no code. The tray talks to `apps/local` only over HTTP, with a `cvn_` token the operator
pastes into it. The root `package.json` runs the web app and the tray with `npm run dev`,
`npm run tray:dev` and `npm run tray:build`. The root `typecheck`, `lint` and `test` scripts and the
root `vitest.config.ts` include `apps/local`; the root `test` script and `vitest.config.ts` also
include `apps/tray`.

## `apps/local/`

The local-first, single-user app (ADR-017), workspace name `@personal-assistant/local`, ESM. It is
the **store** (a SQLite database through `better-sqlite3`, with `sqlite-vec` pinned to exactly
`0.1.9`) and the **service shell**: a Next.js 15 App Router app on `127.0.0.1` with the Host and
Origin guards, the `cvn_` tokens, `runTool` (the constraint gate and the audit), the task, reminder
and constraint tools, the agent routes, the tray's routes, `GET /api/health` and a plain page at
`/`, and `dev:local`, which runs it on 3200 against a throwaway database. Beside the service runs
the **worker** (`src/worker/`, `npm run worker`), whose one job is a daily local backup. It depends on
`@personal-assistant/types` for the tool definitions. `next.config.ts` lists `better-sqlite3` and `sqlite-vec` in
`serverExternalPackages`, so the native addon is never bundled; `eslint.config.mjs` is `apps/web`'s
FlatCompat config.

Its scripts: `dev` (`next dev --turbopack -H 127.0.0.1 -p 3201`), `build` (`next build`), `start`
(`next start -H 127.0.0.1 -p 3202`), `lint` (`next lint` over `src` and `scripts`), `typecheck`
(`tsc --noEmit`, `src` and `scripts`), `test` (`vitest run`, `node` environment by default, with
`@vitejs/plugin-react` registered; the component and route tests, `.tsx` files, opt into jsdom with
`// @vitest-environment jsdom` and use `@testing-library/react`),
`dev:local` (`tsx scripts/dev-local.ts`, which the root `npm run dev:local` runs),
`token:create`, `token:revoke` and `token:list` (`tsx scripts/token.ts`), and `worker`
(`tsx src/worker/index.ts`).

| Path | What it holds |
|---|---|
| `src/middleware.ts` | `middleware(request)`, on the Node runtime, for every path, `OPTIONS` included: applies `guardRequest` with `process.env.PORT`, which Next sets to the port it listens on under both `next dev` and `next start`. Does nothing else, so it needs no database. |
| `src/server/guards.ts` | `checkHost(host, port)`: true only for `127.0.0.1:<port>` or `localhost:<port>` (against DNS rebinding); a missing `Host` or an unknown port is refused. `checkOrigin(origin, port)`: true for no `Origin` (the CLI and the tray send none) or `http://127.0.0.1:<port>` / `http://localhost:<port>`. `guardRequest(headers, port)` returns a plain 403, or null. No response carries an `Access-Control-Allow-*` header. |
| `src/server/db.ts` | The server's one connection per process. `getDb()` memoises a promise, so concurrent first callers share one `openDatabase` and one `migrate`. The path is `CORIVEN_DB_PATH` or `defaultDatabasePath()`; the backup folder `CORIVEN_BACKUP_DIR` or `defaultBackupDir()`. `migrationsDir()` finds `migrations/` from the working directory (`apps/local`, or the repository root under vitest), since `import.meta.url` is not the source file once bundled. `closeDb()` closes it, for scripts and tests. Every route and script uses this module. |
| `src/server/tokens.ts` | Tokens for every client but the browser page (ADR-016, no `user_id`), copied from `apps/web/src/lib/agent/token.ts`. `createToken(db, name)` returns `cvn_` plus 32 random bytes in base64url and stores only the SHA-256 hex in `agent_tokens`. `revokeToken(db, idOrName)` revokes by id, or else every unrevoked token with that name, and returns the count. `listTokens(db)` returns id, name and times, never a hash. `requireToken(request)` reads `Authorization: Bearer cvn_…` and returns null for a known, unrevoked token (setting `last_used_at`), or a 401. `requireTokenName(request)` does the same and returns `{ name }` instead of null, for a route that needs the caller's name. |
| `src/server/constraints.ts` | The constraint gate's halves (ADR-007). `loadConstraints(db)` reads every `constraints` row, `locked` as a boolean. `evaluateConstraint(toolName, input, constraints)` is a copy of `apps/web`'s evaluator without `user_id`: locked first, then the oldest; a scope of `all` or one found in the tool name or input applies; it matches when a word of the rule longer than three letters appears in the tool name or the lower-cased JSON input. |
| `src/server/run-tool.ts` | `runTool({ name, input, source })`, shaped like `apps/web`'s without the user: loads the constraints (fail-open), returns `is_error` with "Action blocked by constraint: …" on a locked match without running the handler, prefixes "Note: this action may relate to a standing constraint …" on an unlocked one, turns a thrown handler error into `is_error`, and for a write tool writes one `audit_log` row (`tool_name`, JSON `input`, `outcome` `executed`/`failed`/`blocked`, `source`). Returns `{ content, is_error }`. |
| `src/server/tools/` | `index.ts`: `TOOLS` maps each name `apps/local` runs to its definition (unchanged from `@personal-assistant/types`'s `TOOL_DEFINITIONS`), its handler and its access (read or write, as `apps/web`'s `TOOL_ACCESS`); `getTool(name)`; `ToolCallSource` (the migration's `source` values). `tasks.ts`: `create_task` (sets `tasks.source`, writes its reminders in one transaction), `update_task`, `list_tasks`, `delete_task`, `add_reminder`, `remove_reminder`, `snooze_reminder`; the tool's `description` is the `notes` column, recurrence is not stored, and times are stored as ISO-8601 UTC (a date with no time is local midnight) and returned in local time with the offset, through `time.ts`. `constraints.ts`: `add_constraint` (a rationale is required) and `list_constraints` (`created_at` in local time). `save-memory.ts`: `save_memory`, a write tool, writes its `content` verbatim through the memory writer with the call's `source` and returns the writer's result as JSON; empty content is `is_error`. `memory.ts`: `recall_memories`, a read tool, embeds the query with `embedQuery` and searches the live memories (`writer.ts`'s `LIVE`) through `vectors.ts`, k = `limit` (5 by default, at most 20), keeping matches within `MATCH_DISTANCE`; it returns `[{ content, created_at, similarity }]` closest first, `created_at` local with the offset, or `No relevant memories found.`, or, when embedding or search fails, `Memory recall is temporarily unavailable.` (not an error). An empty query is `is_error`. The registry's other tools are not in the map. |
| `src/server/memory/` | The memory write path, rewritten from `apps/web/src/lib/memory/`. `embedding.ts`: `embedMemory`, `embedQuery` and `embedMemories` through `gemini()` (`gemini-embedding-2`, 1536 dimensions, at most 100 texts per request, decision 006's prefixes `title: none \| text: ` and `task: search result \| query: `); empty text gives null and is not sent; a failure throws `EmbeddingError`. `writer.ts`: `writeMemory(db, fact, source)` embeds the fact, searches the live memories through `vectors.ts`'s `search` (k = 5, within `MATCH_DISTANCE` 0.4), and within `SUPERSEDE_DISTANCE` 0.08 of the closest writes its successor in one transaction (a tombstone for a fact matching `NEGATION`, else the fact) and points the old row's `superseded_by` at it; otherwise it adds the fact. It returns `{ action: 'added' \| 'updated' \| 'deleted', id, supersedes? }`; a failed embedding still writes the row, with a NULL embedding. `sentinel.ts`: `runSentinel(text, role, source)` skips text under 10 characters, asks for `{ entities, facts }` JSON through `claude.ts`'s `claudeOneShot` (any rejection is `failed: ['extraction']`), upserts each entity by name ignoring case (counting the mention; an unknown type is `thing`) and writes each fact through the writer. It never throws, and returns `{ entities, facts, failed }`, `failed` naming `extraction`, `entity N` or `fact N`. |
| `src/server/time.ts` | Times in and out: stored in UTC, read and written in the PC's local time. `toUtc(value, field)` parses a tool's time input (a date alone is local midnight, a time with no offset is local; an unparseable value throws naming the field). `toLocalIso(utc)` gives a stored time as local ISO-8601 with the offset at that instant, without milliseconds (`2026-12-05T15:00:00-06:00`). `localTimes(row)` converts a row's `due_at`, `remind_at`, `snoozed_until`, `dismissed_at`, `completed_at`, `created_at` and `updated_at`. |
| `src/server/context.ts` | Today in the PC's time zone: `loadToday(db, now)` returns the open tasks due by the end of today (overdue included) and the reminders due today whose task is open (by `snoozed_until` when snoozed, else `remind_at`), with ids and the task's `source`, which `loadAgentContext` builds on; the page at `/` uses `board.ts`'s `loadBoard`, which reuses `localDayBounds`, `localTimezone` and `formatInTimezone`. `loadAgentContext` and `renderAgentContext` give `apps/web`'s session-start summary as text and JSON, capped at `AGENT_CONTEXT_MAX_CHARS` (6000), with up to 8 active goals (`last_activity_at` descending, nulls last), 8 `person` entities (`last_mentioned` descending, nulls last) and 10 live memories as facts (`created_at` descending). In the JSON each task has `due` (a display string) and `due_at`, and each reminder `at` and `remind_at`, both local ISO-8601 with the offset. |
| `src/server/claude.ts` | The launcher, the only code in `apps/local` that spawns `claude` (the owner's Claude Code on their subscription), modelled on Doctrine Developer's `runner.js`. `findClaude()`: the full path of `claude.exe` on Windows (`claude` elsewhere) in the first `PATH` folder that holds it, then `~/.local/bin`, or null. `prepareClaude()`: the refusal, the binary and the child's environment, `{ file, env }`, which the launcher's calls and the chat's Agent SDK query both use. Every call refuses before any spawn while `ANTHROPIC_API_KEY` is non-empty; an empty one is dropped from the child's environment. `ClaudeUnavailableError`, shaped like `MissingKeyError`, has a `reason` of `api-key-set`, `not-installed` or `not-logged-in` and a message naming the fix, never an environment value. `claudeStatus()`: `claude --version` and `claude auth status --json` (`loggedIn` must be true), no model call; resolves `{ reachable: true, version }`. `claudeOneShot({ system, message, timeoutMs? })`: `claude -p --output-format json --model <sentinelModel()> --system-prompt … --tools "" --strict-mcp-config`, hooks disabled and no saved session, the message on stdin, in `os.tmpdir()`, killed at the timeout (60 s by default); resolves the JSON's `result`, or rejects with a `ClaudeCallError` (non-zero exit, `is_error: true`, unreadable output, timeout) holding neither the prompt nor the output. Every child is spawned by its full path with no shell; the spawner, environment, platform and home folder can be injected. |
| `src/server/chat/` | The in-app chat's server side, behind `POST` and `GET /api/chat`. `engine.ts`: `runChat(text)` runs one `@anthropic-ai/claude-agent-sdk` `query` per message on the owner's Claude Code login: `chatModel()`'s model, `buildSystemPrompt` as the system prompt, `prepareClaude()`'s binary and environment (a `ClaudeUnavailableError` is the one `error` event), no built-in tools and only the tools server's tools allowed, no settings files, no other MCP servers, hooks disabled, no saved session, `cwd` in `os.tmpdir()`, and `MAX_TURNS` (10) as the turn limit. The earlier rows from `loadHistory` reach the query as a transcript ahead of the new message. Text deltas become `text_delta` events; each assistant reply is stored as an `assistant` row and each `tool_use` yields an event; tool results become `tool_result` events and a `user` row; tool names are stored and sent without the `mcp__coriven__` prefix. A failed result or a thrown error is an `error` event and a `chat_error` log, and the limit hit is an `error` naming 10; a chat stopped partway aborts the query and stores `INTERRUPTED_RESULT` for an unanswered call. The Sentinel starts after the reply, not awaited. `tools-server.ts`: `createChatToolsServer()`, an in-process MCP server (`createSdkMcpServer`) with one tool per `TOOLS` entry under its own name, description and schema (each property an optional `z.any()` carrying its JSON Schema), each calling `runTool` with source `chat` and returning its `content` as text with `is_error` as `isError`; `chatToolNames()` and `bareToolName()`. `store.ts`: `chat_messages` rows in Anthropic content-block format (`appendMessage`, `loadHistory`, `listMessages`). `prompt.ts`: `buildSystemPrompt`. |
| `src/server/json-body.ts` | `readJsonObject(request)`: the body as a JSON object, or the 400 "Body must be a JSON object" that both `POST` agent routes return for an array, a string, invalid JSON or no body. |
| `src/server/config-file.ts` | The owner's `config.json`, the file the CLI uses, read fresh on every call. `configPath(env, platform)`: `CORIVEN_CONFIG_PATH`, else the CLI's path rules (copied, not imported). `geminiKey()`: the key in force, `GEMINI_API_KEY` winning when set, even as `''` (no key). There is no Anthropic key reader: Claude runs on the Claude Code login. `hasUnusedAnthropicKey()`: whether the file holds a non-empty `anthropic_api_key`, which nothing uses, so `/settings` can say it can be removed; it reads the file only and never returns the value. `models()`: `models.chat` and `models.sentinel`. `setKeys({ gemini_api_key? })`: sets the given key, trimmed, and keeps every other key, a leftover `anthropic_api_key` included; any other name is ignored, so it never writes `anthropic_api_key`. An empty or whitespace-only key is a `ConfigFileError` naming the key, never its value, and nothing is written; the write is a temporary file in the same folder renamed over the file, creating the folder when missing. A file that isn't a JSON object is a `ConfigFileError` naming the file only. |
| `src/server/ai.ts` | `gemini()`: the `GoogleGenAI` client, built from `geminiKey()` with `{ apiKey }` when first asked for and cached by its key, so an edited `config.json` takes effect without a restart; with no key it throws `MissingKeyError` naming `gemini_api_key`, `config.json` and `GEMINI_API_KEY`, never a value. `chatModel()` and `sentinelModel()`: `models.chat` / `models.sentinel` from `config.json`, else `CHAT_MODEL` (`claude-sonnet-5-5`) / `SENTINEL_MODEL` (`claude-haiku-5-5`). There is no Anthropic client: every Claude call goes through `claude.ts` or the chat's Agent SDK query on the owner's Claude Code login. |
| `src/app/api/agent/` | The agent routes, each behind `requireToken`, keeping `apps/web`'s contract: `tools/[name]/route.ts` (`POST`: 404 for a tool not in the map, 400 for a body that is not a JSON object, else a 200 `{ content, is_error }` from `runTool` with `source: 'claude-code'`), `tell/route.ts` (`POST`, behind `requireTokenName`: 400 without a non-empty `text` or over 8,000 characters, 503 naming `gemini_api_key` when it is missing, 503 for a `config.json` that can't be read, 503 with the `ClaudeUnavailableError`'s message when `claudeStatus()` fails, else `runSentinel(text, 'user', <token name>)` and its `{ entities, facts, failed }`) and `context/route.ts` (`GET`: text, or JSON with `?format=json`). |
| `src/server/reminders.ts` | `loadDueReminders(db, now)`: the tray's due query, `apps/web`'s without the user. Each `task_reminders` row with `remind_at` at most 24 hours after `now` (no lower bound, so an overdue one keeps coming back), not snoozed past `now`, not dismissed, on a task neither `done` nor `cancelled`, ordered by `remind_at` then `rowid`, as `{ id, task_id, remind_at, snoozed_until, dismissed_at, created_at, task: { title, status } }`. Times compare as `toISOString()` strings. |
| `src/app/api/tasks/` | The tray's routes, each behind `requireToken`, at `apps/web`'s paths and in its shapes: `due/route.ts` (`GET`: the JSON array from `loadDueReminders` at the request's time) and `[id]/snooze/route.ts` (`POST`, `[id]` the reminder: 400 "minutes must be a positive number" unless `minutes` is a number above 0, 404 "Reminder not found" for an unknown id, each with its own failed `audit_log` row with `source: 'tray'`; otherwise `snooze_reminder` through `runTool` with `source: 'tray'`, and a 200 with the updated reminder row, or a 500 `{ error }` when the tool fails or is blocked). |
| `src/app/layout.tsx`, `src/app/globals.css`, `src/app/page.tsx` | The root layout, a server component: imports `theme.css` and `globals.css`, puts `shell` on `<body>` and renders `AppShell` around the page. `globals.css` is layout only (the grid of page and dock, the drawer's fixed position), with no colour and no custom property. `/`: the overview board, a dynamic server component: `FirstRunNotice` at the top while `geminiKey()` is missing (or the config file can't be read); an Anthropic key doesn't count, a `pagehead` with today's date, then `TodaySection`, `UpcomingSection` and `GoalsSection` from `loadBoard(await getDb(), new Date())`. |
| `src/server/board.ts` | The board's queries: `loadBoard(db, now, timezone = localTimezone())` returns `{ timezone, today, upcoming, goals }`. `today.tasks`: open tasks due before the end of the local day, overdue included; `today.reminders`: reminders firing today (by `snoozed_until` when snoozed, else `remind_at`), not dismissed, whose task is open, with the task's `title` and `source`. `upcoming` holds the same for the `UPCOMING_DAYS` (7) local days after today, bounded with `localDayBounds` so a DST week still ends at local midnight. Each `BoardItem` has `at` (local ISO-8601 with the offset), `time` and `date` (display strings in `timezone`; `date` only off today), `due` (overdue or within the hour of `now`, never on `upcoming`), `overdue`, and `resting` (a reminder snoozed past `now`, which is then not due). `goals`: active goals with `momentum` and `projectCount`, the `projects` linked by `goal_id`. `inTimeOrder(...lists)` merges tasks and reminders earliest first. |
| `src/app/actions.ts` | The board's server actions (`'use server'`), each refused unless the request carries the service's own `Origin` (`checkOrigin` on `next/headers`; the middleware lets a request with no `Origin` through), then run through `runTool` with `source: 'web'`: `markTaskDone(taskId)` (`update_task` with status `done`) and `snoozeReminder(reminderId, '15m' \| '1h' \| 'tomorrow')` (`snooze_reminder` with the minutes from now; "tomorrow" is 9:00 on the next local day, by `Date`'s local setters). Each returns `{ ok: true }` and calls `revalidatePath('/')`, or `{ ok: false, message, held }` with `runTool`'s content, `held` when a locked constraint blocked it. |
| `src/components/board/` | The board's sections, server components, each a `section` with its title, its rows in a `section__list`, or an `EmptyState` when it has none: `TodaySection` ("Nothing due today") and `UpcomingSection` ("Nothing coming up"), both an `ItemSection` of `ItemRow`s, and `GoalsSection` ("No active goals"; each goal a `row` with its momentum and project count). `ItemRow`, a client component: one `row` (`row--due` or `row--resting`), its time and date in `row__time`, its title, a `tag` with its source (`unknown` when null), a `state` word (Overdue, Due now, Snoozed until …), and quiet buttons always visible: Done for a task, Snooze 15 min, Snooze 1 hour and Tomorrow for a reminder. A failed action, or one whose call rejects, shows its message inline, as `state--held` "Held by your rule" or `state--failed` "Didn't work", and the row stays as it was. `__tests__/board.test.tsx` (jsdom, the actions mocked): the empty states, the source and time, the design system's classes and the inline error. |
| `src/server/activity.ts` | The activity page's queries, read only, on `audit_log`. `listActivity(db, { source?, before?, limit? }, timezone = localTimezone())` returns `{ items, nextBefore }`, ordered `created_at DESC, id DESC`: `limit` 50 by default, clamped to 1–200; `source` one of the migration's sources, any other value ignored; `before` the `id` of the last row shown, the page holding the rows whose `(created_at, id)` sorts below it (a `before` naming no row is ignored); `nextBefore` the last item's `id` when older rows exist. Each `ActivityItem` has `id`, `toolName`, `outcome` (`executed`, `blocked` or `failed`), `source` (`null` when none), `at` (local ISO-8601 with the offset), `time` (a display string in `timezone`) and `summary`. `listActivitySources(db)`: the distinct non-null sources. `summariseInput(input)`, pure: the first non-empty `title`, `name`, `content`, `text` or `query`, else the first string value, else the field names, as one line of at most 80 characters; `(unreadable input)` for input that isn't JSON, never a throw. |
| `src/app/activity/page.tsx` | `/activity`, a dynamic server component: a `pagehead` "Activity", a `segmented` filter of links ("All" and each source from `listActivitySources`, the current one `aria-current="true"`), the rows as `ActivityRow`s in a `section__list` or an `EmptyState` "No activity yet", and, when `nextBefore` is set, an "Older" `button--quiet` link carrying `before` and the current `source`. |
| `src/components/activity/` | `ActivityRow`: one audited write as a `row`, its time in `row__time`, its summary, tool name and a `tag` with its source (`unknown` when null); `blocked` is `row--held` with `state--held` "Held by your rule", `failed` is `row--failed` with `state--failed` "Didn't work", and `executed` has no state. `__tests__/activity.test.tsx` (jsdom): the row's outcomes and source, the page on an in-memory database (empty, the filter, the rows and Older), and the nav's Activity link. |
| `src/app/settings/` | `page.tsx`: `/settings`, a dynamic server component: a `pagehead` "Settings", a line naming `configPath(process.env)` and saying `GEMINI_API_KEY` overrides it, a line saying the Anthropic key in `config.json` is not used and can be removed while `hasUnusedAnthropicKey()` is true (no part of its value is shown), and one `KeyForm`, "Gemini API key", given only the key in force's last four characters (never the full key) and the variable's name when it is set. A config file that can't be read shows its error and the page still renders. `actions.ts`: `saveKey(name, previous, form)`, a server action shaped for `useActionState`, refused unless the request carries the service's own `Origin` (as the board's actions); a name other than `gemini_api_key` is refused with "Unknown key." and writes nothing; otherwise it calls `setKeys` with the form's `key`, then `revalidatePath('/settings')` and `revalidatePath('/')`. An empty value, or one `setKeys` refuses, comes back as `{ ok: false, message }`, never a throw. |
| `src/components/settings/`, `src/components/FirstRunNotice.tsx` | `KeyForm`, a client component: one key as a `field`, its state `state--done` "Set" with `field__value` holding the last four characters or `state--due` "Needs a key", a hint when the environment variable is in force, a password input and one `button--primary` "Save", disabled with "Enter a key first" beside it while the input is empty; a refused save shows `state--failed` with its message. `FirstRunNotice`: the `notice` "Chat and memory need your AI keys — add them in Settings", its link a `notice__link` to `/settings`. `__tests__/settings.test.tsx` (jsdom, `next/headers` and `next/cache` mocked, a temp config through `withConfigFileEnv`): the page never shows a full key, its states and classes, the action, the home page's notice, the nav's Settings link and no raw colour. |
| `src/app/loading.tsx`, `src/app/error.tsx`, `src/app/not-found.tsx` | The route states: `loading.tsx` renders `LoadingState`; `error.tsx`, a client component, renders `ErrorState` with the error and Next's `reset` as "Try again"; `not-found.tsx` renders `EmptyState` with a link home. |
| `src/components/states/` | The shared states every screen uses, exported from `index.ts`, styled with the role utilities only. `EmptyState({ title, help?, action? })`: a heading, an optional help line and an optional action, a link (`{ label, href }`) or a button (`{ label, onClick }`). `LoadingState({ lines })`: `lines` skeleton bars in an `aria-busy` `status` element named "Loading" by a visually hidden label. `ErrorState({ title, error, onRetry? })`: a heading, the message (`error.message`, or the string given; never the stack) and a "Try again" button when `onRetry` is given. |
| `src/components/AppShell.tsx`, `src/components/nav.tsx` | `AppShell`, a client component: the `appbar` (the `wordmark` with the mark as inline SVG, `Nav`, and a "Chat" button in drawer mode), the page in the main column, and the chat in an `aside` with `dock`. `useSyncExternalStore` on `matchMedia('(max-width: 900px)')` switches to drawer mode (the server renders the docked column): the aside gains `dock--drawer` and is hidden until "Chat" opens it; the close control in `dock__head` hides it. `nav.tsx`: `NAV_LINKS`, one entry per page ("Today" → `/`, "Activity" → `/activity` and "Settings" → `/settings`), and `Nav`, a `nav` of `nav__link`s marking the current page with `aria-current`. |
| `src/components/chat/` | The chat's screen, on `GET` and `POST /api/chat`. `types.ts`: client copies of the history entry, `ChatEvent` and the view model (turns of text parts and tool calls); nothing here imports from `server/`. `sse.ts`: `readEvents(body)` yields each `data:` frame's event, keeping a frame split across chunks; `historyToTurns(history)` pairs each `tool_use` with its `tool_result` by id (failed on an error or no result) and drops user messages holding only tool results; `clockTime` takes `HH:MM` from a local ISO string as written. `ChatPanel`: loads the history (`LoadingState`, then `EmptyState` or the turns), posts `{ text }` with an `AbortController` and folds the events into one Coriven turn, shows `state--working` while it streams, keeps a stopped reply, and shows `ErrorState` on an `error` event, a non-2xx answer or a network failure, whose "Try again" resends the text. `Message` (text as React text only, never markup), `ToolCard` (collapsed by default, `--working` and `--failed`), `Composer` (Enter sends, Shift+Enter is a new line, empty is not sent, Send becomes Stop while streaming). |
| `src/components/__tests__/`, `src/components/chat/__tests__/`, `src/components/board/__tests__/` | `board` (the board's sections and `ItemRow`, with the actions mocked) under jsdom; `app-shell` (the shell's parts, and the drawer with `matchMedia` mocked), `chat-panel` (loading, streaming, stopping, errors and the design system's classes, with `fetch` mocked) under jsdom; `sse` (the frame reader, the history's turns, and `findRawColours` on the shell's and the chat's files) under node. |
| `src/app/api/health/route.ts` | `GET /api/health`, Node runtime, no token: `{ ok: true, sqlite, vec, claude }`, `sqlite` and `vec` from `select sqlite_version(), vec_version()`, and `claude` from `claudeStatus()`: `{ reachable: true }`, or `{ reachable: false, error }` with the error's message. The check's answer is reused for a minute; a stale one is returned at once while a fresh check runs, and with none yet the request waits at most a second, then says it is checking, so the tray's 2 s probe is never held on it. Never a `-p` call; still a 200 when Claude can't be reached. |
| `src/server/__tests__/` | `guards` (the functions and `middleware`), `tokens`, `db` (a temp file, with the default paths mocked to throw), `health` (with the launcher's status check stubbed), `claude` (the launcher, with the spawn stubbed and `PATH` and the home folder pointed at temp folders; no real `claude` is started), `run-tool` (the gate, the audit row and the source), `time` (UTC to local and back, under a fixed zone), `tools` (each ported handler through `runTool`, and its times local), `agent-routes` (the three routes, with and without a token, the launcher and the embeddings mocked), `embedding`, `writer`, `sentinel` and `save-memory` (the memory write path, with the Gemini client, the launcher or `embedding.ts` mocked), `memory-tools` (`recall_memories`, with `embedding.ts` mocked), `context` (the summary's goals, people and facts, and the cap), `reminders` (the due query with a fixed clock), `board` (the board's queries with a fixed clock and zone), `activity` (the activity queries' order, filter, paging and limit, and `summariseInput`, under a fixed zone), `board-actions` (the board's actions through `runTool`, their audit rows and a locked constraint, with `next/cache` mocked), `tray-routes` (the due and snooze routes, with and without a token, and the snooze's audit rows), and `chat-engine`, `chat-route` and `chat-tools-server` (the chat, with the Agent SDK's `query` stubbed by `chat-model.ts`, which plays scripted SDK messages and calls tools through the MCP server it was given, and puts a stand-in `claude` on a temp `PATH`; no real `claude` is started), on throwaway databases only. `db-env.ts` points each test at its own database. `config-file` (the reader, `configPath` and `setKeys`) runs on a temp `config.json`: `config-env.ts`'s `withConfigFileEnv` points `CORIVEN_CONFIG_PATH` at it and unsets both key variables, so no test reads the owner's file. |
| `scripts/token.ts` | The token commands, on `src/server/db.ts`'s database: `create <name>` prints the token once, `revoke <id or name>`, `list`. |
| `scripts/dev-local.ts` | `npm run dev:local`. Makes `coriven-dev-local-<timestamp>.db` and a backup folder under `os.tmpdir()` (`tempPaths`), refuses to start when either is the owner's (`isOwnersPath`: inside `%APPDATA%\coriven\` in any letter case on Windows, `~/.config/coriven/`, or the folders of `defaultDatabasePath()` and `defaultBackupDir()`; strings only), migrates and seeds through `getDb()` with `CORIVEN_DB_PATH` and `CORIVEN_BACKUP_DIR` set, prints the `dev-local` token, and runs `next dev --turbopack -H 127.0.0.1 -p 3200` with `buildDevEnv`'s environment: the temp paths, and `ANTHROPIC_API_KEY` and `GEMINI_API_KEY` set to `""`. On `SIGINT`, `SIGTERM` or the server's exit it deletes the database, its `-wal` and `-shm` files and the backup folder. Starts only when run directly; the tests import its pure parts. |
| `scripts/seed.ts` | `seed(db, now)`: the made-up data `dev:local` starts with, in one transaction. Tasks in every status, due today in the PC's time zone so `/` shows them; two reminders due within the hour and one snoozed eight hours past `now`; one unlocked and one locked constraint; a `dev-local` token, whose value it returns. |
| `scripts/__tests__/` | `dev-local.test.ts`: the path check (strings only), the built environment, the seed on a temp database (through `loadDueReminders` and `verifyToken`), and the root `dev:local` and `test` scripts. |
| `src/db/open.ts` | `openDatabase(path)`: opens the file (or `:memory:`) with WAL, `foreign_keys`, `busy_timeout`, a 64 MiB `cache_size` and `mmap_size`, and loads sqlite-vec through `vectors.ts`'s `loadVectorExtension(db)`. `defaultDatabasePath()` is `%APPDATA%\coriven\coriven.db` on Windows (`~/.config/coriven/coriven.db` elsewhere), and `defaultBackupDir()` is the `backups` folder beside it. Neither reads the disk. |
| `src/db/migrate.ts` | `migrate(db, { dir, backupDir })`, async: applies the numbered `NNNN_*.sql` files in `dir` in order, each in its own transaction, and records each in `schema_migrations` (version, name, applied_at). A file already recorded never runs again. Before the first pending migration, a file-backed database with tables is copied with `db.backup()` to `backupDir/coriven-<UTC timestamp>-before-<version>.db`. A failing migration rolls back and throws an error naming its file. The timestamp comes from `stamp.ts`. |
| `src/db/stamp.ts` | `utcStamp(date)`: `20261204T213643180Z`, UTC and safe in a Windows file name. Every backup's name carries one, so the migration backups and the daily backups sort together. |
| `src/worker/` | The worker, a Node process beside the service for jobs outside the request cycle (ADR-017). `index.ts`: `startWorker({ dbPath, backupDir, now, timer, log, openDb?, isAlive? })` takes the lock, opens the database with `openDatabase` (never `getDb()`, so it never migrates), runs a check at start and every `CHECK_INTERVAL_MS` (an hour), and returns `{ ready, stop() }`; `stop()` clears the timer, waits for a running check, closes the database and releases the lock. Run directly, it wires `databasePath()` and `backupDir()`, the real clock and timer, logs one JSON line per event, and stops on `SIGINT` and `SIGTERM`. `lock.ts`: `acquireLock(path, { pid?, isAlive? })` writes `worker.lock` (beside the database, `lockPath(dbPath)`) exclusively with the pid; a lock naming a live process throws `WorkerLockedError` naming it, one naming a dead process (`processIsAlive`, `process.kill(pid, 0)`) is taken over; `release()` deletes it only while it names this pid. `backup.ts`: `runBackup(db, { dir, now, log })` writes `coriven-<stamp>-daily.db` with `db.backup()` when the newest daily backup is more than 24 hours old or there is none, skips a database with no tables, removes a partial file and returns `failed` when the copy fails (the next check retries), and keeps the `DAILY_KEEP` (14) newest daily backups; it never touches a migration backup or any other file. `__tests__/`: `backup`, `lock` and `worker`, on temp folders with an injected clock, timer and liveness check. |
| `src/db/vectors.ts` | The only code that calls sqlite-vec (ADR-017). `loadVectorExtension(db)` loads the extension into a connection. `toBlob(v, dims = 1536)` rejects a wrong length, a non-finite value or a zero norm, normalises to unit length and returns a float32 `Buffer`; `fromBlob` reads one back. `search(db, { table, column, query, k, where?, params?, engine? })` returns `{ id, distance }[]` by ascending cosine distance, with `vec_distance_cosine`, or ranked by `1 - dot` in JavaScript with `engine: 'js'`. Table and column names must be plain identifiers; `where` is SQL written in code, its values passed in `params`. |
| `src/db/index.ts` | Re-exports `open`, `migrate` and `vectors`. |
| `src/db/__tests__/` | Tests on throwaway databases only (`:memory:` or files under the OS temp folder): `open`, `migrate` (backup and restore, rollback, from migrations written to a temp folder), `schema` (the checks and the reminder cascade), `vectors` (the `toBlob` guards; sqlite-vec and JavaScript search agreeing). |
| `migrations/0001_initial.sql` | The first schema, `STRICT` tables with no `user_id`: `tasks` (with `source`), `task_reminders` (cascading on its task, ADR-004), `constraints` (what `evaluateConstraint` reads: `rule`, `rationale`, `scope`, `locked`), `audit_log` (JSON `input`, `source`) and `agent_tokens` (only a hash, ADR-016). Ids are `TEXT`, times ISO-8601 UTC `TEXT`, booleans 0/1, and `apps/web`'s enums and `WRITE_SOURCES` become `CHECK`s. |

- **Depends on:** `@personal-assistant/types`, `better-sqlite3`, `sqlite-vec`, `next`, `react`,
  `react-dom`; `tsx` for the token commands and `dev:local`.
- **Used by:** the store (`src/db/`) by `src/server/db.ts`, which every route, the page,
  `requireToken`, `runTool` and `scripts/token.ts` use. The CLI and the MCP server (`packages/cli`)
  call the agent routes over HTTP. The tray polls `GET /api/tasks/due` and posts its snoozes to
  `POST /api/tasks/[id]/snooze`, on the daily instance (`http://127.0.0.1:3202`) by default.

## `apps/tray/`

The Tauri v2 desktop tray, Windows-first (ADR-014). Workspace name `@personal-assistant/tray`. A
thin shell by rule (ADR-003): no database client, no recurrence math, no business logic.

| Path | What it holds |
|---|---|
| `src-tauri/src/main.rs` | Entry point; calls `coriven_tray_lib::run()` in `lib.rs`. |
| `src-tauri/src/lib.rs` | `run()`: registers the autostart, opener and notification plugins and the commands the webview can `invoke` (`secure_store`, `secure_load`, `secure_delete`, `auth_status`, `set_token`, `forget_token`, `reminder_action`, `open_reminder_picker`, `close_window`), loads the stored token with `secure_load()` into `AuthState` at startup, builds the one tray icon and its menu (`setup_tray`: `TrayIconBuilder::with_id("coriven-tray")` with the `Coriven` tooltip, `icons/icon.png` and the menu on right-click; Open App, Token…, Due reminders…, Snooze All, Toggle Autostart, Quit, which stops the service and worker and calls `app.exit(0)`), opens the token and reminder-picker windows, and starts the poll loop on `auth::startup_base_url`'s URL. `run`'s callback prevents only the exit Tauri raises when the last window closes (`ExitRequested` with `code: None`), so closing a window keeps the tray and Quit ends it. `DEFAULT_API_BASE_URL` is `http://127.0.0.1:3202`; `web_app_url()`, which Open App uses, reads `CORIVEN_WEB_URL`, defaulting to it. |
| `src-tauri/src/poll.rs` | The poll loop (`start_poll_loop`, every 5 minutes): with a token from `AuthState::poll_token()`, fetches the request `build_due_request` makes (`GET {base}/api/tasks/due`, `Authorization: Bearer <token>`), de-duplicates by `id|fire time` in a persisted cache, notifies, and flushes queued snoozes. The notification's body is `notification_body(fire time, Local::now())`: `Due 3:00 PM` today, `Due Sun Dec 6, 3:00 PM` another day; the de-dup key and the request stay UTC. A 401 calls `token_refused` with the request's token: `mark_refused(token)` and the `coriven://auth/token-refused` event, which pauses polling until a token is set; a 401 for a token since replaced changes nothing. Does not start the briefing, approvals or pattern polls. Has unit tests in a `mod tests`. |
| `src-tauri/src/briefing.rs`, `approvals.rs`, `patterns.rs` | One poller each, not started (the local service has no such routes): `GET /api/briefing/today` and `POST /api/briefing/{id}/deliver`; `GET /api/approvals/pending`; `GET /api/patterns/new` and `POST /api/patterns/{id}/acknowledge`. |
| `src-tauri/src/offline.rs` | The due-payload cache, and snoozes queued while offline. `build_snooze_request` makes `POST {base}/api/tasks/{reminder id}/snooze` with the bearer token and `{ "minutes": n }`; `post_snooze` sends it. |
| `src-tauri/src/auth.rs`, `secure_store.rs` | `AuthState`: the `cvn_` token in memory, in `no_token`, `token_set` or `token_refused` (`set_token`, `forget_token`, `mark_refused`, `poll_token`, `view`), and the `auth_status`, `set_token` and `forget_token` commands, none of which returns the token. `mark_refused(token)` clears the token only while it is still the one held. `set_token` saves its base URL to `service-url.txt` in the app-data folder; `startup_base_url` picks `CORIVEN_WEB_URL`, else that saved URL, else the default. `secure_store.rs` keeps the token in the OS secure store. |
| `src-tauri/src/actions.rs`, `notify.rs` | Reminder actions from the picker window (a snooze 401 marks the token refused and queues the snooze; dismiss is local); native notifications. |
| `src-tauri/tests/local_service.rs`, `notification_body.rs` | Integration tests on the crate's public API: the due and snooze requests, the token states and `DEFAULT_API_BASE_URL`; the notification body under a fixed zone and clock. Run by `cargo test`, not by the root `npm test`. |
| `src-tauri/tauri.conf.json`, `capabilities/default.json` | The version, window, bundle and CSP configuration (`connect-src 'self' http://127.0.0.1:3202 http://127.0.0.1:3201`); no `trayIcon`, since the icon is built in `lib.rs`; webview permissions. |
| `dist/index.html`, `dist/app.js` | The webview: the token form (paste a `cvn_` token; Save stores it with `secure_store` and calls `set_token` with `apiBaseUrl()`; Forget calls `secure_delete` and `forget_token`), the token state from `auth_status` and the `coriven://auth/token-refused` event, the autostart toggle, the reminder picker. Calls Rust through `window.__TAURI__.core.invoke`. |
| `dist/config.example.js` | Template for the optional `dist/config.js` (gitignored, never committed): `window.CORIVEN_CONFIG.apiBaseUrl`, `http://127.0.0.1:3202`, which `app.js` also falls back to. |
| `scripts/bundle-deps.js` | Run before `tauri dev`/`tauri build`: reports whether `dist/config.js` exists. |
| `src-tauri/icons/source/` | The icons' sources, drawn from the coriven mark (`apps/local/src/app/design/DESIGN.md`, "The mark"): `app.svg`, the mark on a rounded square of paper, from which `npx tauri icon` generates the bundle icons (`32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.ico`); `tray.svg`, the mark alone in pen on a transparent ground, rendered to `icon.png` (the tray icon) at 32 × 32. |
| `tests/icons.test.js`, `tests/tray-config.test.js`, `vitest.config.js` | Vitest, run by the workspace's `test` script and the root `npm test`. `icons.test.js`: each bundle icon `tauri.conf.json` names and each tray icon `lib.rs` embeds exists with its format and size (read from the PNG and ICO headers), the tray icon's corners are transparent, and the source SVGs hold the mark in their colours. `tray-config.test.js`, reading the files as text: `tauri.conf.json` has no `app.trayIcon`; `lib.rs` builds one tray icon with its tooltip, menu and icon; the version is the same in `tauri.conf.json`, `package.json`, `Cargo.toml`, `Cargo.lock` and the root `package-lock.json`; `run` prevents only the exit with `code: None`; Quit stops the service before `app.exit(0)`. |
| `gen_icons.py` | The old placeholder icon generator, no longer used. |

- **Depends on:** `apps/local`'s tray routes, over HTTP with a `cvn_` token.
- **Used by:** nobody in the code; it is run by the user on the desktop.
- `scripts/local/tray-local.test.mjs`, run by the root `npm test`, checks the tray's files as text: no
  Supabase reference, the CSP, the base URL, and the pollers no longer started.

## `apps/web/`

The Next.js 15 App Router application, workspace name `web`. Everything server-side runs here: UI,
Server Actions, API routes, the chat engine, memory extraction, and the scheduled jobs. Source is
under `src/`; `@/*` maps to `apps/web/src/*`.

**Top level**

| Path | What it holds |
|---|---|
| `src/middleware.ts` | Refreshes the Supabase session on every request and redirects unauthenticated requests to `/signin`, except `/`, `/signin*`, `/api/auth*`, and Bearer calls to the paths in `TRAY_API_ROUTES`. `/api/agent` and `/api/agent/*` are never redirected, with or without a Bearer header: the agent routes are token-only and return their own 401 JSON. |
| `next.config.ts` | Transpiles `@personal-assistant/types`; permanent redirects for retired routes (`/chat`, `/today` → `/`, `/approvals` → `/activity`, `/memory` and `/constraints` → `/settings/…`). |
| `vitest.config.ts`, `vitest.setup.ts` | Test config: `node` environment by default, `globals: true`, jest-dom matchers, a `scrollIntoView` stub. |
| `eslint.config.mjs` | `next/core-web-vitals` and `next/typescript`. |
| `src/types/supabase.ts` | Generated database types (`Database`, `Json`), regenerated with `npx supabase gen types typescript --local`. |

**`src/app/` — routes**

| Path | What it holds |
|---|---|
| `layout.tsx`, `page.tsx` | Root layout; `/` is the public landing page when signed out and the overview inside `AuthedShell` when signed in. |
| `(auth)/signin/` | Sign-in page, form and Server Action. |
| `(app)/` | Signed-in pages. `layout.tsx` checks the user, reads `profiles.timezone`, and wraps pages in `AuthedShell`. Pages: `tasks`, `goals`, `goals/[id]`, `projects/[id]`, `email`, `email/[id]`, `activity`, `settings` (with `constraints`, `memory`, `integrations`, `tokens`). `settings/tokens` is the Access tokens panel: it lists the user's agent tokens by their safe columns (never `token_hash`), creates one and shows it once, and revokes one. |
| `actions/` | Server Actions (`'use server'`) per domain: `agent-tokens`, `approvals`, `chat`, `constraints`, `email`, `goals`, `integrations`, `memory`, `profile`, `tasks`. Most use the cookie-auth client so RLS applies; `chat.ts` and `tasks.ts` also use the service-role client, and `agent-tokens.ts` writes only through it, taking the user from the cookie session. |
| `api/chat/route.ts` | `POST`: the chat endpoint. Streams Server-Sent Events from `runChatEngine`. |
| `api/cron/*/route.ts` | Scheduled jobs, `GET`, guarded by `Authorization: Bearer $CRON_SECRET` (timing-safe compare): `nightly`, `daily-briefing`, `email-poll`, `calendar-sync`, `meeting-prep`, `followup-detection`, `detect-patterns`, `weekly-review`. |
| `api/tasks/`, `api/briefing/`, `api/approvals/pending/`, `api/patterns/` | The routes the tray calls, using `createApiServerClient` (Bearer JWT or cookie). `api/tasks/route.ts` and `api/tasks/[id]/route.ts` serve tasks to the browser. |
| `api/tools/[toolName]/route.ts` | Turns a chat tool on or off for the user (`tool_permissions`), called from Settings. |
| `api/agent/tools/[name]/route.ts` | `POST`: runs one tool for a terminal client. Token-authenticated through `authenticateAgentRequest` (never a browser session); 401 without a valid token, 404 for a name not in `ALL_TOOL_NAMES`, 400 for a body that isn't a JSON object. Otherwise it runs the tool through `runTool` with source `claude-code` and returns `{ content, is_error }` with status 200, a blocked or failed tool included. |
| `api/agent/tell/route.ts` | `POST`: tells Coriven a fact for a terminal client (decision 003). Token-authenticated through `authenticateAgentRequest` (never a browser session); 401 without a valid token, 400 unless the body is a JSON object with a non-blank `text` of at most 8,000 characters. Otherwise it runs `runSentinel` on the text with source `claude-code` and returns `{ entities, facts, failed }` with status 200, failures included. |
| `api/agent/context/route.ts` | `GET`: the session-start summary for a terminal client (decision 004). Token-authenticated through `authenticateAgentRequest` (never a browser session); 401 without a valid token, and no query runs. Otherwise it returns the summary from `loadAgentContext` and `renderAgentContext`, capped at 6,000 characters, as `text/plain`, or as JSON with `?format=json`. |
| `api/auth/callback/route.ts` | Supabase Auth callback. |

**`src/lib/` — the logic**

| Folder | What it holds |
|---|---|
| `chat/engine.ts` | `runChatEngine`: loads tool permissions, sentinel mode and constraints; loads memory context; builds the system prompt; runs the Anthropic tool-use loop (up to 10 turns); gates each tool call; saves messages to `conversations` and `conversation_messages`; fires the Sentinel. |
| `chat/tools/registry.ts`, `handlers.ts` | The adapter that types the tool definitions from `@personal-assistant/types` as `Anthropic.Tool` (`TOOL_REGISTRY`, and `ALL_TOOL_NAMES` re-exported) and `executeToolHandler`, which dispatches by name to a handler. Handlers use the service-role client and filter on `user_id` themselves. |
| `chat/constraints/` | `loadConstraintsForUser` and `evaluateConstraint`, the pre-action gate (ADR-007). |
| `memory/` | `sentinel.ts` (`runSentinel`: Haiku extraction, entity upserts, fact writes with a `source` that defaults to `chat`, package assembly, a single write to `sentinel_context`; never throws, and returns what it saved as `{ entities, facts, failed }`, where `failed` holds a short entry for each failure, a failed extraction included), `context-loader.ts` (two-tier read: `sentinel_context`, then inline), `context.ts` (`assembleContext`), `writer.ts`, `embedding.ts` (Gemini `gemini-embedding-2` at 1536 dimensions: `embedMemory`/`embedMemories` for stored memories, `embedQuery` for searches, `MEMORY_MATCH_THRESHOLD` for every `match_memories` call), `reembed.ts` (`reembedMemories`: re-embeds every stored memory, run by `scripts/reembed-memories.ts`; no `@/` imports), `tools.ts` (handlers for the memory tools). |
| `approvals/` | `payload-validator.ts`, `audit.ts` (`writeAudit` to `audit_log`), `executors/router.ts` (`executeApprovedAction`: claims the row, re-checks constraints, runs the email or calendar executor, writes the terminal status and audit). |
| `jobs/` | Job logic behind the crons and some tools: `briefing.ts`, `weekly-review.ts`, `momentum.ts`, `meeting-prep.ts`, `detect-patterns.ts`. |
| `email/`, `calendar/`, `integrations/nango.ts` | Provider access through Nango tokens; inbox triage, follow-up detection, calendar sync. |
| `agent/` | Personal access tokens for the agent routes (ADR-016). `token.ts`: `generateAgentToken` (`cvn_` plus 32 random bytes, base64url), `hashAgentToken` (SHA-256 hex), `AGENT_TOKEN_PATTERN`. `auth.ts`: `authenticateAgentRequest`, which reads only `Authorization: Bearer cvn_…`, looks up the unrevoked row by hash with the service-role client, and returns `{ userId, tokenId }` or null. `api/agent/tools/[name]/route.ts`, `api/agent/tell/route.ts` and `api/agent/context/route.ts` authenticate with it. `context.ts`: `loadAgentContext` (today's open and overdue tasks and today's reminders in the user's `profiles.timezone`, active goals, key people and recent unsuperseded facts, each read from its table with the service-role client filtered by `user_id`; a failing query leaves its section empty) and `renderAgentContext` (plain text and JSON, no IDs, `Nothing scheduled.` when empty, trimmed from the bottom to `AGENT_CONTEXT_MAX_CHARS`, 6,000, with a final `…(trimmed)` line). |
| `supabase/` | The client factories: `server.ts` (`createServiceClient`, service-role, server only), `auth-server.ts` (cookie session, RLS), `api-server.ts` (Bearer or cookie), `auth-client.ts` (browser), `client.ts` (anon). |
| `security/egress.ts` | `neutralizeUntrustedOutput`, used on email content returned to the model. |
| `surfaces/registry.ts` | The UI surfaces (rail entries, routes, which tools belong to each) and `surfaceForPathname`. |
| `source.ts` | `WRITE_SOURCES` and `WriteSource`: the values allowed in `audit_log.source` and `tasks.source` (the chat, Claude Code, the web app, the tray, approvals, and one per cron route). A test keeps the migration's check constraints equal to it. |
| `utils/timezone.ts`, `constants/patterns.ts`, `anthropic.ts` | Timezone helpers; pattern constants; the Anthropic client and model ids. |

**`src/components/`**: React components by domain (`approvals`, `briefing`, `chat`, `constraints`,
`email`, `goals`, `integrations`, `layout`, `memory`, `overview`, `providers`, `settings`, `tasks`).
The shell is `layout/authed-shell.tsx` → `layout/app-shell.tsx` (`Rail` plus `WorkspacePanel`
holding `ChatPane`). Today `WorkspacePanel` puts the chat on the left and the page panel on the
right; `Docs/open-work.md` U-1 moves the chat to the right. `providers/` holds the conversation,
panel and timezone contexts.

- **Depends on:** `packages/types/`, the Supabase database defined by `supabase/migrations/`,
  Anthropic, Gemini (embeddings), Nango.
- **Used by:** browsers, Vercel Cron, and the tray.

## `packages/`

Workspace packages: `packages/types/`, the shared types and the chat's tool definitions, and
`packages/cli/`, the `coriven` command. The root `typecheck` and `test` scripts and the root
`vitest.config.ts` include both.

## `packages/cli/`

`@personal-assistant/cli`: the `coriven` command, which reaches the agent routes
(`/api/agent/tools/:name`, `/api/agent/tell`, `/api/agent/context`) from any terminal (decisions
001 and 002). Its `build` script bundles `src/index.ts` with esbuild into one CommonJS file,
`dist/coriven.js` (ignored by git), with a `#!/usr/bin/env node` banner; `bin` points at it.
`@personal-assistant/types` is bundled in, so the bin runs with plain `node` outside the monorepo.
Its other scripts are `typecheck` (`tsc --noEmit`) and `test` (`vitest run`, `node` environment).

| Path | What it holds |
|---|---|
| `src/index.ts` | `main(argv, io)`: dispatches the subcommands and returns an exit code; `io` carries stdin, stdout, stderr and env, so tests run it in-process. `--help` lists every subcommand; `mcp` hands off to `src/mcp.ts`. The bundle, built with `__CORIVEN_BIN__` defined, calls `main` with the real process. |
| `src/commands.ts` | The subcommands (`context`, `context --hook`, `today`, `task add`, `remind`, `tell`, `recall`, `token set`), parsed with `node:util` `parseArgs`. `--priority` and `--repeat` are checked against `create_task`'s lists in `TOOL_DEFINITIONS` before any request. `context --hook` turns every failure into one stderr line and exit 0, with `HOOK_TIMEOUT_MS` (5000) unless `io.hookTimeoutMs` is set. |
| `src/mcp.ts` | `coriven mcp`. `createMcpServer({ env })` builds an `@modelcontextprotocol/sdk` server whose tool list is every name in `ALL_TOOL_NAMES` with its `TOOL_DEFINITIONS` description and `input_schema`, plus `coriven_tell` and `coriven_context`; calls go through `createClient`, with the token and URL resolved per call, and every error becomes an MCP error result. `mcp(args, io)` runs it over `StdioServerTransport` until stdin ends. |
| `src/client.ts` | `createClient({ baseUrl, token, timeoutMs })`: one function per route shape, `Authorization: Bearer` on each request, and typed errors (`UnauthorizedError`, `UnknownToolError`, `HttpStatusError`, `NetworkError`, `TimeoutError`) whose messages name the base URL and never the token. |
| `src/config.ts` | `configPath(env, platform)`: `<APPDATA>\coriven\config.json` on Windows, `<XDG_CONFIG_HOME>/coriven/config.json` or `<HOME>/.config/coriven/config.json` elsewhere, from the `env` passed in. `resolveSettings` lets `CORIVEN_TOKEN` and `CORIVEN_URL` win over the file; the default URL is `http://localhost:3201`. `writeTokenConfig` changes only `token` and `url`, keeps every other key, and writes with mode `0o600`. |
| `src/time.ts` | `withOffset`: an ISO 8601 time with no offset gets the machine's local offset; one with an offset or `Z` passes through; anything else is a `TimeError`. |
| `src/__tests__/` | `stand-in.ts` (a `node:http` server on port 0 that records requests, and a temporary config folder) and the tests: `commands`, `hook`, `config`, `bundle` (builds, then runs `node coriven.js --help` from a folder under the OS temp folder) and `mcp` (the SDK's in-memory client, and the bundle as a child process over stdio). |

- **Depends on:** `packages/types/` and `@modelcontextprotocol/sdk` (both bundled); `esbuild` to build.
- **Used by:** Claude Code and the operator, from a terminal, and Claude Code through `coriven mcp`.

## `packages/types/`

`@personal-assistant/types`: TypeScript types shared across the workspace, and the chat's tool
definitions. `package.json` points `main` and `types` at `src/index.ts`; there is no build, and
the web app consumes the source (`transpilePackages` in `next.config.ts`, an alias in
`apps/web/vitest.config.ts`).

- `src/index.ts` re-exports one module per domain: `task`, `tool`, `tool-definitions`,
  `conversation`, `memory`, `integration`, `approval`, `email`, `calendar`, `pattern`,
  `weekly-review`.
- `src/tool-definitions.ts`: the one source of every tool's name, description and JSON input
  schema (`TOOL_DEFINITIONS`, plain `ToolDefinition` objects) and `ALL_TOOL_NAMES`, the list that
  seeds default `tool_permissions` rows. It does not import `@anthropic-ai/sdk`;
  `apps/web/src/lib/chat/tools/registry.ts` adapts the definitions to `Anthropic.Tool`.
- `src/__tests__/`: `task.test.ts` and `tool-definitions.test.ts`.
- **Depends on:** nothing.
- **Used by:** `apps/web/` and `packages/cli/`. The tray does not use it.

## `scripts/`

Operator scripts, run from the root with `npx tsx`. Not a workspace: `npm run typecheck`,
`npm run lint` and `npm test` don't cover the TypeScript scripts, so each is a thin wrapper over
logic in `apps/web/src/`, imported by relative path. `scripts/local/` has its own section.

- `reembed-memories.ts`: re-embeds every stored memory with Gemini through `reembedMemories`
  (`apps/web/src/lib/memory/reembed.ts`). A dry run unless `--apply` is passed; reads
  `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `GEMINI_API_KEY` from the
  environment and prints the counts and failed ids.
- **Depends on:** `apps/web/src/lib/memory/`, `@supabase/supabase-js`.
- **Used by:** the operator, by hand (see `running.md`).

## `scripts/local/`

Plain Node tests (`.mjs`), run by the root `npm test` with `node --test "scripts/local/*.test.mjs"`.

- `tray-local.test.mjs`: the tray's checks as text (see `apps/tray/`).
- **Depends on:** nothing but Node.
- **Used by:** the root `npm test`. `npm run dev:local` is `apps/local/scripts/dev-local.ts`.

## `supabase/`

The Supabase project definition for the local stack.

- `config.toml`: `project_id = "coriven"`, Postgres 17, local ports 54420–54429 (API 54421, DB
  54422, Studio 54423, the `[local_smtp]` email-testing server 54424, analytics 54427, pooler
  54429, shadow DB 54420, the edge runtime inspector 54428). Auth `site_url` and the redirect URL
  are `http://127.0.0.1:3200`, the test slot; `npm run dev:local` serves `apps/local` there, not
  `apps/web`.
- `config.toml` enables seeding on `db reset`, but no seed file is tracked.
- **Used by:** `npx supabase start` / `db reset` locally. Production is a linked project the
  operator manages; only the operator runs `npx supabase db push`.

## `supabase/migrations/`

SQL-first migrations, named `YYYYMMDDHHMMSS_description.sql`, applied in order. Never edit one
that has been applied; fix forward in a new file.

- The schema they build: `profiles` (timezone, briefing time, `sentinel_mode`), `tasks`,
  `task_reminders` (which replaced the initial `reminders` table, dropped in
  `20260620140813`), `tool_permissions`, `conversations`,
  `conversation_messages`, the memory tables (`entity_profiles`, `memories` with a pgvector
  column, `user_context`, `conversation_summaries`, `sentinel_context`), the `match_memories` RPC,
  `behavioral_constraints`, `life_areas`, `goals`, `projects`, `daily_briefings`, `integrations`,
  `approval_queue`, `audit_log` (hardened to append-only), `email_metadata`, `calendar_events`,
  `meeting_briefs`, `followup_candidates`, `detected_patterns`.
- `audit_log` and `tasks` carry a nullable `source`, checked against the values of
  `WRITE_SOURCES` in `apps/web/src/lib/source.ts`; rows written before it have none.
- Every table carries `user_id` referencing `auth.users.id` with row-level security on it (the
  project's rule, per `CLAUDE.md`). Some migrations only grant permissions or seed
  `tool_permissions` rows for newer tools.
- **Used by:** `apps/web/` at run time; `apps/web/src/types/supabase.ts` is generated from the
  result.
