/**
 * Where a write came from — stored in audit_log.source and tasks.source (S-2).
 *
 * The migration 20261202190000_add_source_to_audit_log_and_tasks.sql checks both columns
 * against exactly these values; a test keeps the two lists equal. A new value needs a new
 * migration that widens both check constraints.
 */
export const WRITE_SOURCES = [
  // The in-app chat.
  'chat',
  // Claude Code, through the agent routes.
  'claude-code',
  // A person in the web app.
  'web',
  // The desktop tray.
  'tray',
  // An approved action being executed, or an approval decision.
  'approval',
  // One per cron route in vercel.json.
  'nightly',
  'daily-briefing',
  'email-poll',
  'calendar-sync',
  'meeting-prep',
  'followup-detection',
  'detect-patterns',
  'weekly-review',
] as const

export type WriteSource = (typeof WRITE_SOURCES)[number]
