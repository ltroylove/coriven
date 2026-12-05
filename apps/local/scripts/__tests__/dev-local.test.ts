import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultBackupDir, defaultDatabasePath, openDatabase } from '../../src/db/open'
import { migrate } from '../../src/db/migrate'
import { migrationsDir } from '../../src/server/db'
import { loadDueReminders } from '../../src/server/reminders'
import { verifyToken } from '../../src/server/tokens'
import { buildDevEnv, isOwnersPath, tempPaths } from '../dev-local'
import { seed } from '../seed'

/** True when `path` is `dir` or inside it. */
function isUnder(path: string, dir: string): boolean {
  const rel = relative(dir, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')

describe('isOwnersPath', () => {
  it("AC1: refuses a path inside %APPDATA%\\coriven\\, in any letter case on Windows", () => {
    const inside = join(appData, 'coriven', 'other.db')
    expect(isOwnersPath(inside)).toBe(true)
    expect(isOwnersPath(join(appData, 'coriven', 'backups', 'x.db'))).toBe(true)
    // Strings only: Windows compares paths without regard to letter case.
    expect(isOwnersPath('C:\\Users\\Someone\\AppData\\Roaming\\CORIVEN\\coriven.db', 'win32')).toBe(true)
    expect(isOwnersPath('c:\\users\\someone\\appdata\\roaming\\Coriven\\Backups', 'win32')).toBe(true)
  })

  it('AC1: refuses a path inside ~/.config/coriven/', () => {
    expect(isOwnersPath(join(homedir(), '.config', 'coriven', 'coriven.db'))).toBe(true)
    expect(isOwnersPath('/home/someone/.config/coriven/coriven.db', 'linux')).toBe(true)
  })

  it('AC1: refuses the path defaultDatabasePath() returns, and the default backup folder', () => {
    expect(isOwnersPath(defaultDatabasePath())).toBe(true)
    expect(isOwnersPath(defaultBackupDir())).toBe(true)
  })

  it('AC1: accepts a path under os.tmpdir(), and a near-miss name', () => {
    expect(isOwnersPath(join(tmpdir(), 'coriven-dev-local-1.db'))).toBe(false)
    expect(isOwnersPath(join(appData, 'coriven-other', 'x.db'))).toBe(false)
  })
})

describe('buildDevEnv', () => {
  it('AC3: blanks the AI keys and points the database and backups under os.tmpdir()', () => {
    const paths = tempPaths(new Date('2026-06-20T12:00:00.000Z'))
    const env = buildDevEnv(
      { ANTHROPIC_API_KEY: 'made-up-anthropic', GEMINI_API_KEY: 'made-up-gemini', PATH: '/bin' },
      paths,
    )
    expect(env.ANTHROPIC_API_KEY).toBe('')
    expect(env.GEMINI_API_KEY).toBe('')
    expect(env.PATH).toBe('/bin')
    expect(env.CORIVEN_DB_PATH).toBe(paths.db)
    expect(env.CORIVEN_BACKUP_DIR).toBe(paths.backup)
    expect(isUnder(env.CORIVEN_DB_PATH!, tmpdir())).toBe(true)
    expect(isUnder(env.CORIVEN_BACKUP_DIR!, tmpdir())).toBe(true)
    expect(paths.db).toMatch(/coriven-dev-local-\d+\.db$/)
    expect(isOwnersPath(paths.db)).toBe(false)
    expect(isOwnersPath(paths.backup)).toBe(false)
  })
})

describe('seed', () => {
  let dir: string | null = null

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = null
  })

  async function freshDb() {
    dir = mkdtempSync(join(tmpdir(), 'coriven-seed-test-'))
    const db = openDatabase(join(dir, 'seed.db'))
    await migrate(db, { dir: migrationsDir(), backupDir: join(dir, 'backups') })
    return db
  }

  it('AC2: writes tasks in several statuses, two due reminders and one snoozed, two constraints and a dev-local token', async () => {
    const db = await freshDb()
    try {
      const now = new Date()
      const token = seed(db, now)

      const statuses = db.prepare('SELECT DISTINCT status FROM tasks').all() as { status: string }[]
      expect(statuses.length).toBeGreaterThan(1)

      const due = loadDueReminders(db, now)
      expect(due).toHaveLength(2)
      const snoozed = db
        .prepare('SELECT id FROM task_reminders WHERE snoozed_until IS NOT NULL AND snoozed_until > ?')
        .all(now.toISOString()) as { id: string }[]
      expect(snoozed).toHaveLength(1)
      expect(due.map(r => r.id)).not.toContain(snoozed[0].id)
      for (const r of due) {
        const ms = Date.parse(r.remind_at) - now.getTime()
        expect(ms).toBeGreaterThan(0)
        expect(ms).toBeLessThanOrEqual(60 * 60 * 1000)
      }

      const constraints = db.prepare('SELECT locked FROM constraints ORDER BY locked').all() as { locked: number }[]
      expect(constraints.map(c => c.locked)).toEqual([0, 1])

      const tokens = db.prepare('SELECT name FROM agent_tokens WHERE revoked_at IS NULL').all() as { name: string }[]
      expect(tokens).toEqual([{ name: 'dev-local' }])
      expect(verifyToken(db, token)).toBe(true)
    } finally {
      db.close()
    }
  })

  it('AC2: all of the seed text is made up: no emails, links, phone numbers or street addresses', async () => {
    const db = await freshDb()
    try {
      seed(db, new Date())
      const text = [
        ...(db.prepare('SELECT title, notes FROM tasks').all() as { title: string; notes: string | null }[]).flatMap(t => [
          t.title,
          t.notes ?? '',
        ]),
        ...(db.prepare('SELECT rule, rationale FROM constraints').all() as { rule: string; rationale: string }[]).flatMap(
          c => [c.rule, c.rationale],
        ),
      ]
      expect(text.length).toBeGreaterThan(0)
      for (const value of text) {
        expect(value).not.toMatch(/@/)
        expect(value).not.toMatch(/https?:|www\./i)
        expect(value).not.toMatch(/\d{3}[-. ]?\d{3}[-. ]?\d{4}/)
        expect(value).not.toMatch(/\d+ \w+ (street|st|avenue|ave|road|rd|lane|ln)\b/i)
      }
    } finally {
      db.close()
    }
  })
})

describe('the root scripts', () => {
  it('AC4: dev:local runs apps/local, db:local:users is gone, and test still runs scripts/local/*.test.mjs', () => {
    const root = fileURLToPath(new URL('../../../../package.json', import.meta.url))
    const { scripts } = JSON.parse(readFileSync(root, 'utf8')) as { scripts: Record<string, string> }
    expect(scripts['dev:local']).toBe('npm run dev:local -w apps/local')
    expect(scripts).not.toHaveProperty('db:local:users')
    expect(scripts.test).toContain('node --test "scripts/local/*.test.mjs"')
  })
})
