# Coriven: instructions for agents

**`CLAUDE.md` holds this repository's rules, and they apply to every agent and reviewer.** Read it
first. `Docs/open-work.md` is the only list of open work.

The rules a review should hold every change to:

- **The repository is public.** No facts about anyone's life in issues, pull requests, commit
  messages, fixtures, test accounts or documents. Test data is made up.
- **Tests make no live AI calls.** The Anthropic and Gemini clients are mocked.
- **`apps/local` is the live app** (ADR-017: local-first, single-user, SQLite). `apps/web` is
  reference only; it gets no new features or fixes.
- **`apps/local` stays bound to `127.0.0.1`**, with its `Host`, same-`Origin` and token checks. A
  change that loosens them needs the operator. There is no `user_id`, no row-level security and no
  sign-in in `apps/local`.
- **Paths no automated run touches:**
  - `%APPDATA%\coriven\` (the owner's real database, backups and keys);
  - every `.env*` file except the template `.env.example`;
  - `apps/tray/dist/config.js`.

  `supabase/migrations/**` is frozen.
- **Branch flow:** feature → `development` → `main`. Pull requests target `development`; only the
  operator merges into `main`.
