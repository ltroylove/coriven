---
datecreated: "2026-12-02"
lastupdated: "2026-12-02T00:00:00"
version: "1.0"
type: adr
status: Accepted
domain: architecture
adrid: "ADR-016"
deciders: "Roy Love"
product:
  - "coriven"
tags: [auth, bearer, token, agent, cli, mcp, api, supabase]
relateddocuments:
  - "Docs/architecture/decisions/ADR-015-api-bearer-auth-for-desktop-tray.md"
  - "Docs/open-work.md"
  - "apps/web/src/lib/agent/auth.ts"
  - "apps/web/src/lib/agent/token.ts"
  - "supabase/migrations/20261202200000_add_agent_tokens.sql"
---

# ADR-016: Personal Access Tokens for the Agent Routes

**Status**: Accepted **Date**: 2026-12-02 **Deciders**: Roy Love **Related**: ADR-015 (Bearer JWT auth for the tray), open-work item S-3, decision 001 (`Docs/open-work.md`, Decisions in force)

**Amends**: ADR-015, for the agent routes only. The tray keeps its Supabase JWT and `createApiServerClient`.

---

## Context

The terminal client — the `coriven` CLI and MCP server (open-work items L-1 and L-2) — will call
the agent routes (#36, #37, #38). It needs a credential of its own.

ADR-015 gave the tray its one bearer path: the tray forwards a Supabase session JWT, and
`createApiServerClient` hands it to an anon-key client so RLS applies. That fits the tray, which
holds a refreshable session in its webview. It does not fit the terminal client:

1. **The JWT expires every hour.** A CLI or an MCP server started by Claude Code has no webview
   to refresh a session in. A credential that dies hourly forces the user to sign in again and
   again, or the client to hold a refresh token, which is a longer-lived and broader secret.
2. **The service-role key is not an option.** It bypasses RLS for every user. It never leaves
   the server.
3. **A leaked credential must be revocable by its owner** without signing out every session.

ADR-015 considered and rejected a separate token (its Option 3) because it "bypasses Supabase
auth entirely, requires a new token issuance and rotation mechanism, and loses RLS user-scoping".

---

## Considered Options

- **Option 1: a personal access token per client**, created and revoked by the user in Settings,
  stored only as a hash, resolved server-side to exactly one user.
- **Option 2: the tray's path (ADR-015)** — the terminal client holds a Supabase session and
  forwards its JWT. Hourly expiry; the client must also hold and rotate a refresh token.
- **Option 3: the service-role key in the client.** Rejected outright: it is every user's data.

---

## Decision

**We have decided on Option 1. The agent routes authenticate with a revocable personal access
token. Only its SHA-256 is stored.**

- **Format.** `cvn_` plus 32 random bytes as unpadded base64url: 47 characters, matching
  `/^cvn_[A-Za-z0-9_-]{43}$/`. The prefix makes a leaked token recognisable to secret scanners
  and keeps it apart from a Supabase JWT.
- **Storage.** `public.agent_tokens` holds `user_id`, `name`, `token_hash` (SHA-256, lowercase
  hex, unique), `prefix` (the first 8 characters, for display), `created_at`, `last_used_at` and
  `revoked_at`. The plaintext is returned once, when the token is created, and is never stored or
  logged. A token is 256 bits of randomness, so an unsalted fast hash is enough: there is nothing
  to brute-force from it.
- **Access.** The owner may select their own rows, but not `token_hash`: table privileges are
  revoked from `anon` and `authenticated`, and `authenticated` is granted `SELECT` on the other
  columns only. There is no insert, update or delete policy. Server Actions create and revoke
  tokens with the service-role client, taking the user from the cookie session.
- **Authentication.** `authenticateAgentRequest(request)` in `apps/web/src/lib/agent/auth.ts`
  reads only the `Authorization` header. Anything other than `Bearer cvn_…` returns null without
  a database call. The token is hashed and looked up among unrevoked rows with the service-role
  client; the result is `{ userId, tokenId }` or null. `last_used_at` is written at most once a
  minute.

### Why ADR-015's objection does not hold here

ADR-015 rejected a separate token because it would lose RLS user-scoping. On the agent routes the
scoping does not come from RLS. As planned in `Docs/open-work.md` (S-4 to S-6), they call
Coriven's own code with a `userId`: the chat's tools through `runTool` and `executeToolHandler`,
whose handlers already use the service-role client and filter every query on the `userId` they
are given, and the Sentinel through `runSentinel(userId, …)`. That is how the chat itself runs
today. A token resolves to exactly one user, so the handlers get the same single `userId` the chat
gives them, and scope by it the same way.

The issuance and rotation cost ADR-015 named is the point of this decision: the user creates a
token, names it, sees it once and revokes it. That is the whole mechanism.

### Why This Choice

1. **No hourly expiry.** A token lasts until it is revoked.
2. **Revocable by its owner, one at a time.** Revoking one token does not touch the user's web
   sessions or their other tokens.
3. **Never the service-role key.** The client holds a credential worth one user's data.
4. **Nothing to steal at rest.** A database read of `agent_tokens` yields hashes, and even the
   owner's own session cannot read those.

---

## Consequences

### Positive

- The terminal client has a credential that fits it: long-lived, named, revocable, and scoped to
  one user.
- The tray's path is unchanged.

### Negative

- The API gains another authentication path besides cookies and the tray's JWT. Each path is in
  one place: `auth-server.ts`, `api-server.ts`, `lib/agent/auth.ts`.
- A token has no expiry and no scopes: it can do anything its user can through the agent routes,
  until it is revoked.
- On the agent routes, tenant isolation rests on the handlers' `user_id` filters, not on RLS.

### Mitigation Strategies

- **Only the hash is stored, and the plaintext is shown once.** Tests hold this: no insert
  payload carries the plaintext, and neither the token nor its hash reaches a `console` method.
- **The header is checked before the database.** A malformed header, another scheme or a
  Supabase JWT returns null with no query.
- **Two users' tokens are tested** never to resolve to each other's user.
- **Last used** is shown in Settings, so an unexpected use is visible.

---

## What would reopen this

- An agent route that reads or writes through anything other than handlers scoped by `userId`,
  so that RLS would again be the only isolation.
- A need for per-token scopes, read-only tokens, or expiry dates.
- Supabase offering long-lived, individually revocable user credentials that RLS honours.
- Evidence that a token or its hash leaked through logs, errors or the client's own storage.

---

## References

- ADR-015: `Docs/architecture/decisions/ADR-015-api-bearer-auth-for-desktop-tray.md`
- Migration: `supabase/migrations/20261202200000_add_agent_tokens.sql`
- Token helpers: `apps/web/src/lib/agent/token.ts`
- Authentication: `apps/web/src/lib/agent/auth.ts`
- Server Actions: `apps/web/src/app/actions/agent-tokens.ts`
- Settings panel: `apps/web/src/app/(app)/settings/tokens/`

---

**Last Updated**: 2026-12-02
