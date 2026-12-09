/**
 * `npm run dev:local`: `apps/local` on http://127.0.0.1:3200, the test slot in the ports schedule,
 * against a throwaway database (ADR-017).
 *
 * - A fresh `coriven-dev-local-<timestamp>.db` under the OS temp folder, migrated and seeded with
 *   made-up data (`seed.ts`); the `dev-local` token's value is printed for the CLI and the tray.
 * - `next dev` runs with `CORIVEN_DB_PATH` and `CORIVEN_BACKUP_DIR` in the temp folder and the
 *   Anthropic and Gemini keys set to empty strings, so no live AI call is possible.
 * - The database file, its `-wal` and `-shm` files and the backup folder are deleted on exit.
 * - It refuses to start when either path is in the owner's data folder (`%APPDATA%\coriven\` or
 *   `~/.config/coriven/`) or is the owner's database.
 *
 * The pure parts are exported for the tests; the server starts only when this file is run directly.
 */
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import path, { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultBackupDir, defaultDatabasePath } from '../src/db/open'
import { closeDb, getDb } from '../src/server/db'
import { seed } from './seed'

export const DEV_LOCAL_PORT = 3200
export const DEV_LOCAL_HOST = '127.0.0.1'

export interface DevLocalPaths {
  db: string
  backup: string
}

/** The throwaway database and its backup folder, under the OS temp folder. */
export function tempPaths(now: Date = new Date()): DevLocalPaths {
  const stamp = now.getTime()
  return {
    db: join(tmpdir(), `coriven-dev-local-${stamp}.db`),
    backup: join(tmpdir(), `coriven-dev-local-${stamp}-backups`),
  }
}

/**
 * Runs of folder names that mark the owner's data folder, wherever the home folder is: Windows'
 * `AppData\Roaming\coriven` (folded to lower case before the match) and `.config/coriven`.
 */
const OWNER_SEGMENTS = [
  ['appdata', 'roaming', 'coriven'],
  ['.config', 'coriven'],
]

function containsRun(segments: string[], run: string[]): boolean {
  for (let i = 0; i + run.length <= segments.length; i++) {
    if (run.every((name, j) => segments[i + j] === name)) return true
  }
  return false
}

/**
 * True when `target` is the owner's database, or is inside the owner's data folder: `%APPDATA%\coriven\`,
 * `~/.config/coriven/`, or the folders `defaultDatabasePath()` and `defaultBackupDir()` name. Checks
 * strings only; it never touches the disk. Windows paths compare without regard to letter case.
 */
export function isOwnersPath(target: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = platform === 'win32' ? path.win32 : path.posix
  const fold = (s: string) => (platform === 'win32' ? s.toLowerCase() : s)
  const resolved = fold(p.resolve(target))

  const segments = resolved.split(platform === 'win32' ? /[\\/]+/ : /\/+/)
  if (OWNER_SEGMENTS.some(run => containsRun(segments, run))) return true

  const roots = [
    process.env.APPDATA ? join(process.env.APPDATA, 'coriven') : null,
    join(homedir(), 'AppData', 'Roaming', 'coriven'),
    join(homedir(), '.config', 'coriven'),
    dirname(defaultDatabasePath()),
    defaultBackupDir(),
  ].filter((r): r is string => r !== null)

  return roots.some(root => {
    const rel = p.relative(fold(p.resolve(root)), resolved)
    return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel))
  })
}

/** The environment `next dev` runs with: `base`, the temp paths, and the AI keys blanked. */
export function buildDevEnv<E extends Record<string, string | undefined>>(
  base: E,
  paths: DevLocalPaths,
): E & { CORIVEN_DB_PATH: string; CORIVEN_BACKUP_DIR: string; ANTHROPIC_API_KEY: ''; GEMINI_API_KEY: '' } {
  return {
    ...base,
    CORIVEN_DB_PATH: paths.db,
    CORIVEN_BACKUP_DIR: paths.backup,
    // Empty, not unset, so a `.env*` file cannot fill them in.
    ANTHROPIC_API_KEY: '',
    GEMINI_API_KEY: '',
  }
}

/** Deletes the database, its `-wal` and `-shm` files and the backup folder. */
function removeFiles(paths: DevLocalPaths): void {
  for (const file of [paths.db, `${paths.db}-wal`, `${paths.db}-shm`, paths.backup]) {
    try {
      rmSync(file, { recursive: true, force: true })
    } catch (err) {
      console.error(`dev:local: could not delete ${file}: ${err instanceof Error ? err.message : err}`)
    }
  }
}

async function main(): Promise<void> {
  const paths = tempPaths()
  for (const target of [paths.db, paths.backup]) {
    if (isOwnersPath(target)) throw new Error(`dev:local refuses to use ${target}: it is in the owner's data folder.`)
  }

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    removeFiles(paths)
  }
  process.on('exit', cleanup)

  process.env.CORIVEN_DB_PATH = paths.db
  process.env.CORIVEN_BACKUP_DIR = paths.backup
  let token: string
  try {
    token = seed(await getDb())
  } finally {
    await closeDb()
  }

  console.log(`dev:local: a throwaway database at ${paths.db}`)
  console.log(`dev:local: the dev-local token (for the CLI and the tray): ${token}`)
  console.log(`dev:local: http://${DEV_LOCAL_HOST}:${DEV_LOCAL_PORT}/`)

  const appDir = dirname(dirname(fileURLToPath(import.meta.url)))
  const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next')
  const child = spawn(
    process.execPath,
    [nextBin, 'dev', '--turbopack', '-H', DEV_LOCAL_HOST, '-p', String(DEV_LOCAL_PORT)],
    { cwd: appDir, env: buildDevEnv(process.env, paths), stdio: 'inherit' },
  )

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
      else {
        cleanup()
        process.exit(0)
      }
    })
  }

  child.on('exit', code => {
    cleanup()
    process.exit(code ?? 0)
  })
  child.on('error', err => {
    console.error(`dev:local: could not start next dev: ${err.message}`)
    cleanup()
    process.exit(1)
  })
}

function isRunDirectly(): boolean {
  if (!process.argv[1]) return false
  const fold = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s)
  return fold(path.resolve(process.argv[1])) === fold(fileURLToPath(import.meta.url))
}

if (isRunDirectly()) {
  main().catch(err => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
