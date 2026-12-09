-- S-2 (issue #34): record where every write came from.
--
-- Adds a nullable `source` column to audit_log and to tasks. Rows written before this
-- migration have no source, so the columns stay NULL for them.
--
-- The allowed values are WRITE_SOURCES in apps/web/src/lib/source.ts; a test keeps the
-- two lists equal. A new value needs a new migration that widens both constraints.
--
-- The append-only grants on audit_log (20260705060000_harden_audit_log_append_only.sql)
-- are unchanged: adding a column does not touch them.

ALTER TABLE public.audit_log ADD COLUMN source text;

ALTER TABLE public.audit_log
  ADD CONSTRAINT audit_log_source_check
  CHECK (source IS NULL OR source IN (
    'chat', 'claude-code', 'web', 'tray', 'approval',
    'nightly', 'daily-briefing', 'email-poll', 'calendar-sync',
    'meeting-prep', 'followup-detection', 'detect-patterns', 'weekly-review'
  ));

COMMENT ON COLUMN public.audit_log.source IS
  'Where the audited write came from: chat, claude-code, web, tray, approval, or the cron route of a scheduled job. NULL for rows written before S-2.';

ALTER TABLE public.tasks ADD COLUMN source text;

ALTER TABLE public.tasks
  ADD CONSTRAINT tasks_source_check
  CHECK (source IS NULL OR source IN (
    'chat', 'claude-code', 'web', 'tray', 'approval',
    'nightly', 'daily-briefing', 'email-poll', 'calendar-sync',
    'meeting-prep', 'followup-detection', 'detect-patterns', 'weekly-review'
  ));

COMMENT ON COLUMN public.tasks.source IS
  'Where the task was created: chat, claude-code, web, tray, approval, or the cron route of a scheduled job. NULL for tasks created before S-2.';
