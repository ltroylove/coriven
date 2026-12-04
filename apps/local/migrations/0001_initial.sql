-- The first single-user schema (ADR-017): no user_id, no row-level security.
--
-- Conventions for every table:
--   ids are TEXT (crypto.randomUUID() in code);
--   times are ISO-8601 UTC TEXT;
--   booleans are INTEGER 0/1;
--   JSON is TEXT with a json_valid CHECK;
--   apps/web's enums become CHECK (col IN (...)).
--
-- The source values are WRITE_SOURCES in apps/web/src/lib/source.ts, as they stand.

CREATE TABLE tasks (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  notes        TEXT,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'in_progress', 'done', 'cancelled')),
  priority     TEXT NOT NULL DEFAULT 'medium'
               CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  due_at       TEXT,
  source       TEXT CHECK (source IS NULL OR source IN (
                 'chat', 'claude-code', 'web', 'tray', 'approval', 'nightly', 'daily-briefing',
                 'email-poll', 'calendar-sync', 'meeting-prep', 'followup-detection',
                 'detect-patterns', 'weekly-review')),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
) STRICT;

CREATE INDEX tasks_status_idx ON tasks (status);
CREATE INDEX tasks_due_at_idx ON tasks (due_at) WHERE due_at IS NOT NULL;

-- Reminders stay a separate table (ADR-004).
CREATE TABLE task_reminders (
  id            TEXT PRIMARY KEY,
  task_id       TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  remind_at     TEXT NOT NULL,
  snoozed_until TEXT,
  dismissed_at  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX task_reminders_remind_at_idx ON task_reminders (remind_at);
CREATE INDEX task_reminders_task_id_idx ON task_reminders (task_id);

-- What the constraint gate reads (ADR-007): apps/web's behavioral_constraints, and
-- evaluateConstraint in apps/web/src/lib/chat/constraints/evaluator.ts. locked is is_locked.
CREATE TABLE constraints (
  id         TEXT PRIMARY KEY,
  rule       TEXT NOT NULL CHECK (length(trim(rule)) > 0),
  rationale  TEXT NOT NULL CHECK (length(trim(rationale)) > 0),
  scope      TEXT NOT NULL DEFAULT 'all',
  locked     INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE audit_log (
  id         TEXT PRIMARY KEY,
  tool_name  TEXT NOT NULL,
  input      TEXT NOT NULL CHECK (json_valid(input)),
  outcome    TEXT NOT NULL,
  source     TEXT CHECK (source IS NULL OR source IN (
               'chat', 'claude-code', 'web', 'tray', 'approval', 'nightly', 'daily-briefing',
               'email-poll', 'calendar-sync', 'meeting-prep', 'followup-detection',
               'detect-patterns', 'weekly-review')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX audit_log_created_at_idx ON audit_log (created_at);

-- Only a hash of a token is ever stored (ADR-016).
CREATE TABLE agent_tokens (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at TEXT,
  revoked_at   TEXT
) STRICT;
