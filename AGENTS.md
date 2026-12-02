# Coriven: instructions for agents

**`CLAUDE.md` holds this repository's rules, and they apply to every agent and reviewer.** Read it
first. `Docs/open-work.md` is the only list of open work.

The rules a review should hold every change to:

- **The repository is public.** No facts about anyone's life in issues, pull requests, commit
  messages, fixtures, test accounts or documents. Test data is made up.
- **Tests make no live AI calls.** Anthropic and OpenAI clients are mocked.
- **Paths that need the operator:** `supabase/migrations/**` is written but applied to production
  only by the operator, and an applied migration is never edited; every `.env*` file except the
  committed template `.env.example` is never read or committed; `apps/tray/dist/config.js` is
  never committed.
- **Branch flow:** feature → `development` → `main`. Pull requests target `development`; only the
  operator merges into `main`.
