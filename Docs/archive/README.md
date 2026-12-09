# Docs/archive

Everything here is **not current**. Nothing in this folder is used to decide what to build.
**`Docs/open-work.md` is the only list of open work**, and it supersedes every plan, backlog and
epic below. Whatever was still open in these documents was carried into it before they were
moved here.

Archived does not mean "was a bad idea" or "still needs doing". Most of this is work that shipped,
or planning that a later document replaced.

| Folder | What's in it |
|---|---|
| `2026-12-02-consolidation/` | Everything that was live when development resumed on 2026-12-02 and the open work was consolidated. See below. |
| `2026-06-24-blueprint/` | The documents the master blueprint consolidated on 2026-06-24: the first PRD and stack notes, the vision, early plans, and three research reports. Its own `README.md` is from that consolidation and names the blueprint as the source of truth; the blueprint is now archived too. |

## The 2026-12-02 consolidation

| Path | What it is | Where its open work went |
|---|---|---|
| `planning/2026-06-24-coriven-master-blueprint.md` | The master product and architecture blueprint, the single source of truth until now. | Superseded by `Docs/open-work.md` and the architecture documents that stay in `Docs/architecture/`. |
| `planning/backlog.md` | BL-001 to BL-005. | BL-001, BL-003, BL-004 and BL-005 are in `open-work.md` under their own ids. BL-002 became Epic 9. |
| `planning/` (the rest) | Brainstorms and design notes: Epic 6, the sentinel mode toggle, BL-002's design, Epic 9's shared contracts and compatibility report. | Built, or carried as described for Epic 9 below. |
| `implementation/_main/completed/` | Epics 1 to 7, all shipped. | Nothing open. |
| `implementation/iterations/completed/` | The waves of Epics 1 to 7, all shipped. | Nothing open. |
| `implementation/iterations/wave-1.2.1-smoke-test.md` | The June 2026 production smoke test. | Nothing open; a new deployment is item E-2. |
| `implementation/_main/deferred/epic-8-productization.md` and `implementation/iterations/deferred/` | Epic 8: billing, tiers, the entity cap, onboarding, PWA and web push, tray distribution. | Out of scope for now. Not carried. |
| `implementation/_main/epic-9-experience-redesign.md` and `implementation/iterations/wave-9.*` | Epic 9: the experience redesign. | See below. |
| `reports/` | Conformance reviews of Epics 4 to 6 and security audits of Epics 4 and 5 and Wave 5.3.3. | Point-in-time reviews; nothing open. |

### What happened to Epic 9

Feature 9.1 shipped (PR #23): the icon rail, the chat anchored on the left, one server-persisted
conversation, and approvals moved to an inline card and `/activity`. Features 9.2 to 9.5 were never
built.

On 2026-12-02 the plan for picking Coriven back up re-scoped it. Most talking now happens in
Claude Code, so the in-app chat stays **docked on the right**: Epic 9's left-anchored chat, which
widens to the full width when the panel closes, is superseded and reversed by item U-1. The one
conversation, the overview board, designed states and design tokens are kept (U-2 to U-6). The
rail, `⌘K`, responsive breakpoints, tool deep links and the WCAG audit are listed in
`open-work.md` as later. Epic 9's planned ADR-016 and ADR-017 were never written.
