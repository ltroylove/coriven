// @vitest-environment node
/**
 * WRITE_SOURCES — the one list of the places a write can come from (S-2, issue #34).
 * The migration's check constraints must allow exactly these values, and the generated
 * types must carry the `source` column on audit_log and tasks.
 */
import { describe, it, expect, expectTypeOf } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WRITE_SOURCES, type WriteSource } from '@/lib/source'
import type { Database } from '@/types/supabase'

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', '..')
const MIGRATION = join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20261202190000_add_source_to_audit_log_and_tasks.sql',
)

/**
 * The values listed in `<table>`'s `source IS NULL OR source IN (…)` check constraint.
 * The match stays inside one `ALTER TABLE <table> ADD CONSTRAINT … CHECK` statement
 * (`[^;]`), so one table's constraint can never stand in for another's.
 */
function allowedValues(sql: string, table: string): string[] {
  const block = new RegExp(
    `ALTER TABLE\\s+(?:public\\.)?${table}\\s+ADD CONSTRAINT\\s+\\w+[^;]*?CHECK\\s*\\(\\s*source IS NULL OR source IN\\s*\\(([^)]*)\\)`,
    'i',
  ).exec(sql)
  if (!block) throw new Error(`no source check constraint for ${table}`)
  return [...block[1].matchAll(/'([^']+)'/g)].map(m => m[1])
}

describe('WRITE_SOURCES and the source migration', () => {
  it('AC1: the migration adds a nullable source to audit_log and tasks, each checked against exactly WRITE_SOURCES', () => {
    const sql = readFileSync(MIGRATION, 'utf8')
    const expected = [...WRITE_SOURCES].sort()

    for (const table of ['audit_log', 'tasks']) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE\\s+(?:public\\.)?${table}\\s+ADD COLUMN\\s+source\\s+text\\b(?!\\s+NOT NULL)`, 'i'))
      expect(allowedValues(sql, table).sort()).toEqual(expected)
      expect(sql).toMatch(new RegExp(`COMMENT ON COLUMN\\s+(?:public\\.)?${table}\\.source\\b`, 'i'))
    }
  })

  it('AC1: WRITE_SOURCES names the chat, Claude Code, the web app, the tray, approvals and every cron route', () => {
    const vercel = JSON.parse(readFileSync(join(REPO_ROOT, 'vercel.json'), 'utf8')) as { crons: { path: string }[] }
    const cronSources = vercel.crons.map(c => c.path.replace('/api/cron/', ''))

    expect([...WRITE_SOURCES].sort()).toEqual(
      ['chat', 'claude-code', 'web', 'tray', 'approval', ...cronSources].sort(),
    )
    expect(new Set(WRITE_SOURCES).size).toBe(WRITE_SOURCES.length)
  })

  it('AC11: the generated types carry source on the audit_log and tasks rows', () => {
    type Tables = Database['public']['Tables']
    expectTypeOf<Tables['audit_log']['Row']['source']>().toEqualTypeOf<string | null>()
    expectTypeOf<Tables['tasks']['Row']['source']>().toEqualTypeOf<string | null>()
    expectTypeOf<NonNullable<Tables['audit_log']['Insert']['source']>>().toEqualTypeOf<string>()
    expectTypeOf<NonNullable<Tables['tasks']['Insert']['source']>>().toEqualTypeOf<string>()
    expectTypeOf<WriteSource>().toMatchTypeOf<string>()
  })
})
