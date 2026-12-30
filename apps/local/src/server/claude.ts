import { spawn as nodeSpawn } from 'node:child_process'
import { statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sentinelModel } from './ai'

/**
 * The launcher: the only code in `apps/local` that spawns `claude`, the owner's own Claude Code on
 * their subscription. Modelled on Doctrine Developer's `app/main/runner.js` (reference only):
 *
 * - The binary is found by its full path — `claude.exe` on Windows, `claude` elsewhere — in the
 *   `PATH` folders, then in `~/.local/bin`, and spawned with no shell: Windows starts a `.cmd` shim
 *   only through a shell, and the native build is an `.exe`.
 * - While `ANTHROPIC_API_KEY` is non-empty, every call refuses before any spawn: the CLI prefers the
 *   key and would bill the API instead of the subscription. An empty one, which `dev:local` sets, is
 *   dropped from the child's environment instead.
 * - `claudeStatus` asks `claude --version` and `claude auth status --json`, never a model.
 * - `claudeOneShot` runs one `claude -p` call with JSON output, the Sentinel's model, no tools, the
 *   message on stdin (never in a process listing) and a timeout that kills the child.
 *
 * No error's message holds a value from the environment, the prompt or the child's output.
 */

export type ClaudeUnavailableReason = 'api-key-set' | 'not-installed' | 'not-logged-in'

const UNAVAILABLE_MESSAGES: Record<ClaudeUnavailableReason, string> = {
  'api-key-set':
    'ANTHROPIC_API_KEY is set, so Claude would bill the API instead of the subscription: unset ANTHROPIC_API_KEY and restart Coriven',
  'not-installed': 'Claude Code was not found on PATH or in ~/.local/bin: install Claude Code and restart Coriven',
  'not-logged-in': 'Claude Code is not logged in: run claude /login',
}

/** Claude can't be used. Shaped like `ai.ts`'s `MissingKeyError`: the message names what is missing and the fix. */
export class ClaudeUnavailableError extends Error {
  constructor(public readonly reason: ClaudeUnavailableReason) {
    super(UNAVAILABLE_MESSAGES[reason])
    this.name = 'ClaudeUnavailableError'
  }
}

/** A one-shot call that failed. The message never holds the prompt or the child's output. */
export class ClaudeCallError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ClaudeCallError'
  }
}

/** The smallest part of a spawned child the launcher uses, so a test can hand in a fake one. */
export interface LauncherChild {
  stdout: NodeJS.ReadableStream | null
  stdin: NodeJS.WritableStream | null
  kill(signal?: NodeJS.Signals | number): boolean
  on(event: 'error', listener: (err: Error) => void): this
  on(event: 'close', listener: (code: number | null) => void): this
}

/** An environment: `process.env`, or a plain object a test hands in. */
export type Env = Record<string, string | undefined>

export interface SpawnOptions {
  shell: false
  windowsHide: true
  env: Env
  cwd: string
  /** stderr is never read, so it is not piped: a full pipe would stall the child until the timeout. */
  stdio: ['pipe', 'pipe', 'ignore']
}

export type Spawner = (file: string, args: readonly string[], options: SpawnOptions) => LauncherChild

/** What the launcher reads from the host; each defaults to the real one. Tests inject them. */
export interface LauncherDeps {
  spawn?: Spawner
  env?: Env
  platform?: NodeJS.Platform
  homedir?: () => string
}

/** The status check's limit on each of its two children. */
export const STATUS_TIMEOUT_MS = 10_000
/** The one-shot call's limit, unless the caller gives one. */
export const ONE_SHOT_TIMEOUT_MS = 60_000

function resolveDeps(deps: LauncherDeps = {}) {
  return {
    spawn: deps.spawn ?? (nodeSpawn as unknown as Spawner),
    env: deps.env ?? process.env,
    platform: deps.platform ?? process.platform,
    homedir: deps.homedir ?? os.homedir,
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/** The full path of `claude.exe` (Windows) or `claude` in the first `PATH` folder, then `~/.local/bin`; null when neither holds it. */
export function findClaude(deps?: LauncherDeps): string | null {
  const { env, platform, homedir } = resolveDeps(deps)
  const name = platform === 'win32' ? 'claude.exe' : 'claude'
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)
  dirs.push(path.join(homedir(), '.local', 'bin'))
  for (const dir of dirs) {
    const file = path.join(dir, name)
    if (isFile(file)) return file
  }
  return null
}

/**
 * The refusal and the binary, for every caller that starts Claude Code (the launcher here, and the
 * chat's Agent SDK query): the full path of `claude` and the child's environment, a copy of the
 * host's without `ANTHROPIC_API_KEY`. Throws a `ClaudeUnavailableError` while the key is non-empty
 * or when no binary is found; its message never holds a value from the environment.
 */
export function prepareClaude(deps?: LauncherDeps): { file: string; env: Env } {
  const resolved = resolveDeps(deps)
  if (resolved.env.ANTHROPIC_API_KEY) throw new ClaudeUnavailableError('api-key-set')
  const file = findClaude(deps)
  if (!file) throw new ClaudeUnavailableError('not-installed')
  const env = { ...resolved.env }
  delete env.ANTHROPIC_API_KEY
  return { file, env }
}

/** `prepareClaude`, with the spawner the launcher's own calls use. */
function prepare(deps?: LauncherDeps) {
  return { ...prepareClaude(deps), spawn: resolveDeps(deps).spawn }
}

type ChildOutcome = { kind: 'exit'; code: number | null; stdout: string } | { kind: 'spawn-failed' } | { kind: 'timeout' }

/** Runs one child to its end, or kills it at `timeoutMs`. Settles once, and never rejects. */
function runChild(
  spawn: Spawner,
  file: string,
  args: readonly string[],
  { env, input, timeoutMs }: { env: Env; input?: string; timeoutMs: number },
): Promise<ChildOutcome> {
  return new Promise(resolve => {
    let settled = false
    const settle = (outcome: ChildOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(outcome)
    }

    let child: LauncherChild
    try {
      child = spawn(file, args, { shell: false, windowsHide: true, env, cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      resolve({ kind: 'spawn-failed' })
      return
    }

    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // already gone
      }
      settle({ kind: 'timeout' })
    }, timeoutMs)

    // Decoded as one stream, so a character split across two chunks stays whole.
    let stdout = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString()
    })
    child.on('error', () => settle({ kind: 'spawn-failed' }))
    child.on('close', code => settle({ kind: 'exit', code, stdout }))

    if (child.stdin) {
      child.stdin.on('error', () => {
        // a child that exits before reading its input; its exit says what happened
      })
      child.stdin.end(input ?? '')
    }
  })
}

/**
 * Whether Claude can be used, with no model call: `claude --version`, then `claude auth status
 * --json`. Resolves `{ reachable: true, version }`, or rejects with a `ClaudeUnavailableError`.
 */
export async function claudeStatus(deps?: LauncherDeps): Promise<{ reachable: true; version: string }> {
  const { file, env, spawn } = prepare(deps)

  const v = await runChild(spawn, file, ['--version'], { env, timeoutMs: STATUS_TIMEOUT_MS })
  const version = v.kind === 'exit' && v.code === 0 ? /(\d+\.\d+\.\d+)/.exec(v.stdout)?.[1] : undefined
  if (!version) throw new ClaudeUnavailableError('not-installed')

  const a = await runChild(spawn, file, ['auth', 'status', '--json'], { env, timeoutMs: STATUS_TIMEOUT_MS })
  let loggedIn = false
  if (a.kind === 'exit') {
    try {
      loggedIn = (JSON.parse(a.stdout) as { loggedIn?: unknown }).loggedIn === true
    } catch {
      loggedIn = false
    }
  }
  if (!loggedIn) throw new ClaudeUnavailableError('not-logged-in')

  return { reachable: true, version }
}

/**
 * One `claude -p` call: `system` as the system prompt, `message` on stdin, the Sentinel's model, no
 * tools, no MCP servers, no hooks and no saved session. Resolves the JSON output's `result` text.
 * Rejects with a `ClaudeUnavailableError` before any spawn, or a `ClaudeCallError` for a non-zero
 * exit, `is_error: true`, unreadable output or the timeout (which kills the child).
 */
export async function claudeOneShot(
  { system, message, timeoutMs = ONE_SHOT_TIMEOUT_MS }: { system: string; message: string; timeoutMs?: number },
  deps?: LauncherDeps,
): Promise<string> {
  const { file, env, spawn } = prepare(deps)
  const args = [
    '-p',
    '--output-format',
    'json',
    '--model',
    sentinelModel(),
    '--system-prompt',
    system,
    '--tools',
    '',
    '--strict-mcp-config',
    '--settings',
    JSON.stringify({ disableAllHooks: true }),
    '--no-session-persistence',
  ]

  const outcome = await runChild(spawn, file, args, { env, input: message, timeoutMs })
  if (outcome.kind === 'spawn-failed') throw new ClaudeCallError('claude -p could not be started')
  if (outcome.kind === 'timeout') throw new ClaudeCallError(`claude -p timed out after ${timeoutMs} ms and was stopped`)
  if (outcome.code !== 0) throw new ClaudeCallError(`claude -p exited ${outcome.code ?? 'by a signal'}`)

  let parsed: unknown
  try {
    parsed = JSON.parse(outcome.stdout)
  } catch {
    throw new ClaudeCallError('claude -p printed output that is not JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) throw new ClaudeCallError('claude -p printed JSON that is not a result')
  const { is_error: isError, result } = parsed as { is_error?: unknown; result?: unknown }
  if (isError === true) throw new ClaudeCallError('claude -p reported an error')
  if (typeof result !== 'string') throw new ClaudeCallError('claude -p printed JSON with no result text')
  return result
}
