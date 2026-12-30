import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withConfigFileEnv } from './config-env'
import {
  claudeOneShot,
  claudeStatus,
  ClaudeUnavailableError,
  findClaude,
  type Env,
  type LauncherDeps,
  type SpawnOptions,
  type Spawner,
} from '../claude'

/**
 * The launcher with the spawn stubbed: no test starts a real `claude`. `PATH` and the home folder
 * are temp folders, and each fake child answers as the test says.
 */

const config = withConfigFileEnv('coriven-claude-')

/** What a fake child does once spawned: its stdout, its exit code, or nothing at all (hangs). */
interface Answer {
  stdout?: string
  /** stdout as raw chunks, each written on its own tick, so a character can be split across two. */
  chunks?: Buffer[]
  code?: number
  hang?: boolean
  error?: NodeJS.ErrnoException
}

interface FakeChild extends EventEmitter {
  stdout: PassThrough
  stderr: PassThrough
  stdin: PassThrough & { received: string }
  kill: ReturnType<typeof vi.fn<() => boolean>>
}

function fakeChild(answer: Answer): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  const stdin = new PassThrough() as PassThrough & { received: string }
  stdin.received = ''
  stdin.on('data', (chunk: Buffer) => {
    stdin.received += chunk.toString('utf8')
  })
  child.stdin = stdin
  child.kill = vi.fn<() => boolean>(() => {
    setImmediate(() => child.emit('close', null, 'SIGTERM'))
    return true
  })
  setImmediate(() => {
    if (answer.error) {
      child.emit('error', answer.error)
      return
    }
    if (answer.hang) return
    const chunks = answer.chunks ?? (answer.stdout ? [Buffer.from(answer.stdout)] : [])
    const writeNext = (i: number) => {
      if (i < chunks.length) {
        child.stdout.write(chunks[i])
        setImmediate(() => writeNext(i + 1))
        return
      }
      child.stdout.end()
      child.stderr.end()
      setImmediate(() => child.emit('close', answer.code ?? 0, null))
    }
    writeNext(0)
  })
  return child
}

/** A spawner answering each call by its first argument: `--version`, `auth` or `-p`. */
function spawner(answers: Partial<Record<'--version' | 'auth' | '-p', Answer>>) {
  const children: FakeChild[] = []
  const spawn = vi.fn<Spawner>((_file, args) => {
    const key = args[0] as '--version' | 'auth' | '-p'
    const child = fakeChild(answers[key] ?? { code: 1 })
    children.push(child)
    return child
  })
  return { spawn, children }
}

let root: string
let pathA: string
let pathB: string
let home: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'coriven-claude-bin-'))
  pathA = path.join(root, 'a')
  pathB = path.join(root, 'b')
  home = path.join(root, 'home')
  for (const dir of [pathA, pathB, path.join(home, '.local', 'bin')]) mkdirSync(dir, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** Puts an (empty) file named `name` in `dir`. */
function binary(dir: string, name: string): string {
  const file = path.join(dir, name)
  writeFileSync(file, '')
  return file
}

/** The launcher's dependencies: a Windows host, `PATH` = a then b, the temp home, and `env` added. */
function deps(spawn: LauncherDeps['spawn'], env: Env = {}, platform: NodeJS.Platform = 'win32'): LauncherDeps {
  return {
    spawn,
    platform,
    homedir: () => home,
    env: { PATH: [pathA, pathB].join(path.delimiter), ...env },
  }
}

const RESULT_JSON = (result: string, isError = false) =>
  JSON.stringify({ type: 'result', subtype: isError ? 'error_during_execution' : 'success', is_error: isError, result })

describe('findClaude (AC1)', () => {
  it('AC1: on Windows it finds claude.exe in the first PATH folder that holds it', () => {
    binary(pathA, 'claude')
    const exe = binary(pathB, 'claude.exe')
    binary(path.join(home, '.local', 'bin'), 'claude.exe')

    expect(findClaude(deps(vi.fn(), {}, 'win32'))).toBe(exe)
  })

  it('AC1: elsewhere it finds claude, and the first PATH folder wins', () => {
    const first = binary(pathA, 'claude')
    binary(pathB, 'claude')
    binary(pathB, 'claude.exe')

    expect(findClaude(deps(vi.fn(), {}, 'linux'))).toBe(first)
  })

  it('AC1: it falls back to ~/.local/bin when no PATH folder holds it', () => {
    const local = binary(path.join(home, '.local', 'bin'), 'claude.exe')

    expect(findClaude(deps(vi.fn(), {}, 'win32'))).toBe(local)
  })

  it('AC1: it reports none when neither holds it', () => {
    binary(pathA, 'claude.cmd')

    expect(findClaude(deps(vi.fn(), {}, 'win32'))).toBeNull()
    expect(findClaude(deps(vi.fn(), { PATH: '' }, 'linux'))).toBeNull()
  })
})

/** The status check and the one-shot call, each awaited to its rejection, checked to be a `ClaudeUnavailableError` for `reason`. */
async function bothRefuse(d: LauncherDeps, reason: ClaudeUnavailableError['reason']): Promise<ClaudeUnavailableError[]> {
  const errors: ClaudeUnavailableError[] = []
  for (const call of [() => claudeStatus(d), () => claudeOneShot({ system: 'S', message: 'M' }, d)]) {
    const err = await call().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ClaudeUnavailableError)
    expect((err as ClaudeUnavailableError).reason).toBe(reason)
    errors.push(err as ClaudeUnavailableError)
  }
  return errors
}

describe('the refusal while ANTHROPIC_API_KEY is set (AC2)', () => {
  const KEY = 'sk-ant-made-up-key-value'

  it('AC2: the status check and the one-shot call reject with api-key-set, spawn nothing and hold no key', async () => {
    binary(pathA, 'claude.exe')
    const { spawn } = spawner({})
    const d = deps(spawn, { ANTHROPIC_API_KEY: KEY })

    for (const err of await bothRefuse(d, 'api-key-set')) {
      expect(err.message).toContain('bill the API instead of the subscription')
      expect(err.message).not.toContain(KEY)
    }
    expect(spawn).not.toHaveBeenCalled()
  })

  it('AC2: an empty ANTHROPIC_API_KEY does not refuse, and is dropped from the child environment', async () => {
    binary(pathA, 'claude.exe')
    const { spawn } = spawner({
      '--version': { stdout: '2.1.284 (Claude Code)\n' },
      auth: { stdout: JSON.stringify({ loggedIn: true }) },
      '-p': { stdout: RESULT_JSON('ok') },
    })
    const d = deps(spawn, { ANTHROPIC_API_KEY: '' })

    await expect(claudeStatus(d)).resolves.toMatchObject({ reachable: true })
    await expect(claudeOneShot({ system: 'S', message: 'M' }, d)).resolves.toBe('ok')
    for (const call of spawn.mock.calls) {
      expect('ANTHROPIC_API_KEY' in call[2].env).toBe(false)
    }
  })
})

describe('no binary found (AC3)', () => {
  it('AC3: both reject with not-installed, naming PATH and ~/.local/bin, and spawn nothing', async () => {
    const { spawn } = spawner({})
    const d = deps(spawn)

    for (const err of await bothRefuse(d, 'not-installed')) {
      expect(err.message).toContain('Claude Code was not found on PATH or in ~/.local/bin')
    }
    expect(spawn).not.toHaveBeenCalled()
  })
})

describe('the status check (AC4)', () => {
  it('AC4: loggedIn false rejects with not-logged-in, saying to run claude /login, and makes no -p call', async () => {
    binary(pathA, 'claude.exe')
    const { spawn } = spawner({
      '--version': { stdout: '2.1.284 (Claude Code)\n' },
      auth: { stdout: JSON.stringify({ loggedIn: false }) },
    })

    const err = await claudeStatus(deps(spawn)).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(ClaudeUnavailableError)
    expect((err as ClaudeUnavailableError).reason).toBe('not-logged-in')
    expect((err as Error).message).toContain('claude /login')
    expect(spawn.mock.calls.map(c => (c[1] as string[])[0])).not.toContain('-p')
  })

  it('AC4: loggedIn true and a printed version is reachable, from --version and auth status --json only', async () => {
    const exe = binary(pathA, 'claude.exe')
    const { spawn } = spawner({
      '--version': { stdout: '2.1.284 (Claude Code)\n' },
      auth: { stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }) },
    })

    await expect(claudeStatus(deps(spawn))).resolves.toEqual({ reachable: true, version: '2.1.284' })
    expect(spawn.mock.calls.map(c => [c[0], c[1]])).toEqual([
      [exe, ['--version']],
      [exe, ['auth', 'status', '--json']],
    ])
    for (const call of spawn.mock.calls) expect(call[2].shell).toBe(false)
  })

  it('AC4: auth status output that is not JSON is not-logged-in too', async () => {
    binary(pathA, 'claude.exe')
    const { spawn } = spawner({ '--version': { stdout: '2.1.284\n' }, auth: { stdout: 'not json' } })

    await expect(claudeStatus(deps(spawn))).rejects.toMatchObject({ reason: 'not-logged-in' })
  })

  it('AC4: a binary that cannot start is not-installed', async () => {
    binary(pathA, 'claude.exe')
    const enoent = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
    const { spawn } = spawner({ '--version': { error: enoent } })

    await expect(claudeStatus(deps(spawn))).rejects.toMatchObject({ reason: 'not-installed' })
  })
})

describe('the one-shot call (AC5)', () => {
  it('AC5: spawns the found path with no shell, -p, JSON output, the Sentinel model, no tools, the message on stdin, and resolves to result', async () => {
    const exe = binary(pathA, 'claude.exe')
    const { spawn, children } = spawner({ '-p': { stdout: RESULT_JSON('{"entities":[],"facts":[]}') } })

    const out = await claudeOneShot({ system: 'A made-up system prompt', message: 'A made-up message' }, deps(spawn))

    expect(out).toBe('{"entities":[],"facts":[]}')
    expect(spawn).toHaveBeenCalledTimes(1)
    const [file, args, options]: [string, readonly string[], SpawnOptions] = spawn.mock.calls[0]
    expect(file).toBe(exe)
    expect(options.shell).toBe(false)
    expect(args[0]).toBe('-p')
    expect(args.slice(args.indexOf('--output-format'), args.indexOf('--output-format') + 2)).toEqual(['--output-format', 'json'])
    expect(args[args.indexOf('--model') + 1]).toBe('claude-haiku-5-5')
    expect(args[args.indexOf('--system-prompt') + 1]).toBe('A made-up system prompt')
    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual(['--tools', ''])
    expect(args).not.toContain('A made-up message')
    expect(children[0].stdin.received).toBe('A made-up message')
  })

  it('AC5: the result text keeps a character whose bytes arrive in two chunks', async () => {
    binary(pathA, 'claude.exe')
    const bytes = Buffer.from(RESULT_JSON('Zoë'))
    const split = bytes.indexOf(0xc3) + 1
    const { spawn } = spawner({ '-p': { chunks: [bytes.subarray(0, split), bytes.subarray(split)] } })

    await expect(claudeOneShot({ system: 'S', message: 'M' }, deps(spawn))).resolves.toBe('Zoë')
  })

  it('AC5: --model is the models.sentinel override when config.json sets one', async () => {
    binary(pathA, 'claude.exe')
    config.write({ models: { sentinel: 'made-up-sentinel-model' } })
    const { spawn } = spawner({ '-p': { stdout: RESULT_JSON('ok') } })

    await claudeOneShot({ system: 'S', message: 'M' }, deps(spawn))

    const args = spawn.mock.calls[0][1] as string[]
    expect(args[args.indexOf('--model') + 1]).toBe('made-up-sentinel-model')
  })
})

describe('the one-shot call failing (AC6)', () => {
  const PROMPT = 'MADE-UP-PROMPT-MARKER'
  const OUTPUT = 'MADE-UP-OUTPUT-MARKER'

  async function failure(answer: Answer, timeoutMs?: number) {
    binary(pathA, 'claude.exe')
    const { spawn, children } = spawner({ '-p': answer })
    const err = await claudeOneShot({ system: 'S', message: PROMPT, timeoutMs }, deps(spawn)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).not.toContain(PROMPT)
    expect((err as Error).message).not.toContain(OUTPUT)
    return { err: err as Error, child: children[0] }
  }

  it('AC6: a non-zero exit rejects', async () => {
    const { err } = await failure({ stdout: RESULT_JSON(OUTPUT), code: 1 })
    expect(err.message).toMatch(/exited 1/)
  })

  it('AC6: is_error: true rejects', async () => {
    const { err } = await failure({ stdout: RESULT_JSON(OUTPUT, true) })
    expect(err.message).toMatch(/error/)
  })

  it('AC6: output that is not the result JSON rejects', async () => {
    await failure({ stdout: `Here you go: ${OUTPUT}` })
    await failure({ stdout: JSON.stringify({ type: 'result', is_error: false, answer: OUTPUT }) })
  })

  it('AC6: running past the timeout kills the child and rejects', async () => {
    const { err, child } = await failure({ hang: true }, 20)
    expect(err.message).toMatch(/timed out/)
    expect(child.kill).toHaveBeenCalled()
  })
})
