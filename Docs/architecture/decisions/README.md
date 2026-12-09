# Architecture Decision Records (ADRs)

This directory holds Coriven's architecture decision records. ADRs capture significant, hard-to-reverse decisions with their context, options, and consequences.

## Index

| ADR | Title | Status | Source / File |
|-----|-------|--------|---------------|
| ADR-001 | Supabase + pgvector from day one | Superseded by ADR-017 | `04-Architecture.md` §ADRs |
| ADR-002 | The Sentinel context architecture; MVP first | Accepted | `04-Architecture.md` §ADRs |
| ADR-003 | Tauri tray replaces the Node.js daemon | Accepted | `04-Architecture.md` §ADRs |
| ADR-004 | Reminders stay a separate `task_reminders` table | Accepted | `04-Architecture.md` §ADRs |
| ADR-005 | n8n as replaceable worker; start with direct API | Superseded by ADR-013 | `04-Architecture.md` §ADRs |
| ADR-006 | OpenAI embeddings alongside Anthropic | Superseded (Gemini embeddings, S-9) | `04-Architecture.md` §ADRs |
| ADR-007 | Behavioral constraints as an engine-level pre-action gate (lightweight v1) | Accepted | `ADR-007-behavioral-constraint-pre-action-gate.md` |
| ADR-008 | Deterministic daily briefing (no LLM generation) | Accepted | `ADR-008-deterministic-daily-briefing.md` |
| ADR-009 | Approval queue + append-only audit as the external-action gate | Accepted | `ADR-009-approval-queue-audit-gate.md` |
| ADR-010 | Scheduled proactive jobs (cron) over real-time computation | Accepted; Vercel Cron superseded by ADR-017 | `ADR-010-scheduled-proactive-jobs.md` |
| ADR-011 | Entity cap as primary paywall; memory window enforced at retrieval | Superseded by ADR-017 | `ADR-011-entity-cap-paywall-memory-window.md` |
| ADR-012 | Remove the Node.js tray; Tauri is the only tray | Accepted | `ADR-012-tauri-migration-timing.md` |
| ADR-013 | Integration platform — Nango OAuth authority + direct provider APIs (long-tail deferred) | Accepted | `ADR-013-integration-token-authority.md` |
| ADR-014 | Tauri tray as Epic 6 — Windows-first, unsigned local build now | Accepted | `ADR-014-tauri-tray-windows-first.md` |
| ADR-015 | Bearer JWT auth for desktop tray API routes | Superseded by ADR-017 | `ADR-015-api-bearer-auth-for-desktop-tray.md` |
| ADR-016 | Personal access tokens for the agent routes (amends ADR-015) | Accepted; kept by ADR-017 without `user_id` | `ADR-016-agent-personal-access-tokens.md` |
| ADR-017 | Local-first, single-user, on SQLite | Accepted | `ADR-017-local-first-single-user.md` |

> ADR-001–006 are the strategic stack decisions, documented in full inline in `Docs/architecture/_main/04-Architecture.md`. ADR-007+ are epic-level decisions surfaced during `/design-epics` and recorded as standalone files here. ADR-013 supersedes ADR-005 (n8n): the integration write path uses direct provider APIs behind Nango, not n8n.

## Next ADR number

**ADR-018**

## Conventions

- One decision per file: `ADR-{NNN}-{kebab-title}.md`.
- Status: Proposed → Accepted → Deprecated / Superseded by ADR-NNN.
- Link the originating Epic in the **Related** field.
